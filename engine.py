#!/usr/bin/env python3
"""Rust source eligibility and signature helpers for project-scoped reviews."""
import json
import re
from datetime import datetime, timedelta, timezone
from tree_sitter import Language, Parser
import tree_sitter_rust

PARSER = Parser(Language(tree_sitter_rust.language()))

def text_lines(text):
    # Git numbers lines by \n only; str.splitlines would also break on \r, \f and others.
    parts=text.split('\n')
    return parts[:-1] if parts[-1]=='' else parts

def map_line(line, hunks):
    # A zero old-count hunk inserts after that old line (or before line 1 when anchored at 0).
    offset=0
    for old_start,old_count,new_count in hunks:
        delta=new_count-old_count
        if old_count==0:
            if line>old_start: offset+=delta
            continue
        end=old_start+old_count-1
        if old_start<=line<=end: return None
        if line>end: offset+=delta
    return line+offset

def inclusive_row(node):
    row=node.end_point.row
    if node.end_point.column==0 and row>node.start_point.row: row-=1
    return row

def parse_source(data):
    tree=PARSER.parse(data)
    if tree.root_node.has_error: raise ValueError('Rust parse error: baseline not advanced')
    lines=text_lines(data.decode('utf-8')); omit=set(); comments=set()
    def mark(n,s):
        a=n.start_point.row; b=inclusive_row(n); s.update(range(a,b+1))
    def walk(n):
        attrs=[]
        for c in n.children:
            if c.type in ('line_comment','block_comment'): mark(c,comments); continue
            if c.type in ('attribute_item','inner_attribute_item'): attrs.append(c); continue
            if attrs:
                txt=' '.join(data[a.start_byte:a.end_byte].decode() for a in attrs)
                if re.search(r'#\s*\[\s*(?:test|(?:tokio::)?test)\s*\]',txt) or re.search(r'cfg\s*\(\s*(?:test\s*\)|all\s*\(\s*(?:test\b|windows\s*,\s*test\b))',txt):
                    for a in attrs: mark(a,omit)
                    mark(c,omit); attrs=[]; continue
                attrs=[]
            walk(c)
    walk(tree.root_node)
    elig=[i+1 for i,line in enumerate(lines) if i not in omit and line.strip() and not (i in comments and line.lstrip().startswith(('//','/*','*','*/')))]
    return tree, lines, elig, omit

def eligible(data):
    return parse_source(data)[2]

def _node_text(data, node):
    return data[node.start_byte:node.end_byte].decode('utf-8')

def _norm(text):
    return re.sub(r'\s+',' ',text).strip()

def _child(node, kind):
    return next((c for c in node.children if c.type==kind), None)

def _initializer(node):
    seen=False; expr=None
    for c in node.children:
        if not seen:
            if c.type=='=': seen=True
            continue
        if c.type!=';': expr=c
    return expr

def _header_text(data, node):
    end=node.end_byte
    for c in node.children:
        if c.type in ('declaration_list','block'):
            end=c.start_byte; break
    return _norm(_node_text(data, node)[:end-node.start_byte].replace('{',''))

def _item_name(data, node, kind, header):
    if kind=='impl': return header
    for c in node.children:
        if c.type in ('identifier','type_identifier','scoped_identifier'): return _node_text(data, c)
    return header or kind

def _visibility(data, node, forced):
    if forced: return forced
    vis=_child(node,'visibility_modifier')
    return _norm(_node_text(data, vis)) if vis else 'private'

def _leading(node):
    # Outer attributes apply to the next item even when comments sit between them and it.
    attrs=[]; docs=[]; sib=node.prev_sibling
    while sib is not None and sib.type in ('attribute_item','line_comment','block_comment'):
        if sib.type=='attribute_item': attrs.append(sib)
        elif any(c.type=='outer_doc_comment_marker' for c in sib.children): docs.append(sib)
        sib=sib.prev_sibling
    attrs.reverse(); docs.reverse()
    return attrs, docs

def _doc_text(data, nodes):
    parts=[]
    for node in nodes:
        raw=_node_text(data, node).strip()
        if raw.startswith('///'): parts.append(raw[3:].lstrip())
        elif raw.startswith('/**') and raw.endswith('*/'):
            body=raw[3:-2]
            parts.append('\n'.join(re.sub(r'^\s*\*\s?','',ln) for ln in body.split('\n')).strip())
        elif raw.startswith('/**'): parts.append(raw[3:].strip())
    return '\n'.join(p for p in parts if p).strip()

def _unit_end_row(data, node, kind):
    if kind=='function':
        block=_child(node,'block')
        if block is None: return inclusive_row(node)
        if inclusive_row(block)==block.start_point.row: return inclusive_row(node)
        return block.start_point.row
    if kind in ('trait','impl'):
        decl=_child(node,'declaration_list')
        return decl.start_point.row if decl else inclusive_row(node)
    if kind in ('const','static'):
        init=_initializer(node); eq=_child(node,'=')
        if init is not None and eq is not None and init.start_point.row>eq.start_point.row: return eq.start_point.row
        if init is not None and inclusive_row(init)>init.start_point.row: return init.start_point.row
        return inclusive_row(node)
    if kind=='macro_rules':
        opener=next((c for c in node.children if c.type in ('{','(','[')), None)
        return opener.start_point.row if opener else inclusive_row(node)
    if kind in ('macro','mod'): return node.start_point.row
    return inclusive_row(node)

def _interior(data, block):
    if block is None or data[block.start_byte:block.start_byte+1]!=b'{': return ''
    end=block.end_byte-1 if data[block.end_byte-1:block.end_byte]==b'}' else block.end_byte
    return data[block.start_byte+1:end].decode('utf-8')

def _collapse_line(data, lines, block):
    row=block.start_point.row
    line_start=data.rfind(b'\n',0,block.start_byte)+1
    line_end=data.find(b'\n',block.start_byte)
    if line_end<0: line_end=len(data)
    prefix=data[line_start:block.start_byte].decode('utf-8')
    suffix=data[block.end_byte:line_end].decode('utf-8')
    return prefix+'{ … }'+suffix

def _header_body(data, lines, start_row, end_row, node, kind):
    header='\n'.join(lines[start_row:end_row+1]).rstrip()
    rest='\n'.join(lines[end_row+1:inclusive_row(node)+1])
    if kind=='function':
        block=_child(node,'block'); interior=_interior(data, block).strip('\n')
        if block is not None and interior.strip() and inclusive_row(block)==block.start_point.row:
            shown=lines[start_row:end_row+1]
            shown[block.start_point.row-start_row]=_collapse_line(data, lines, block)
            return '\n'.join(shown).rstrip(), interior
        if rest.strip(): return (header+' …' if header.rstrip().endswith('{') else header), rest.rstrip('\n')
        return header, ''
    if kind=='macro_rules' and rest.strip():
        return (header+' …' if '{' in header else header), rest.rstrip('\n')
    if kind in ('const','static','macro') and rest.strip(): return header, rest.rstrip('\n')
    return header, ''

def unit_state(lines, marks):
    if not lines: return None
    kinds=[marks.get(n) if marks.get(n) is not None else marks.get(str(n)) for n in lines]
    if all(k in ('human','agent') for k in kinds): return 'human' if all(k=='human' for k in kinds) else 'agent'
    if all(k=='deferred' for k in kinds): return 'deferred'
    if all(k is None for k in kinds): return 'pending'
    return 'partial'

def visibility_key(visibility):
    return 'pub(in …)' if visibility.startswith('pub(in ') else visibility

_KINDS={
    'function_item':'function','function_signature_item':'signature','struct_item':'struct','union_item':'union',
    'enum_item':'enum','trait_item':'trait','impl_item':'impl','type_item':'type','associated_type':'type',
    'const_item':'const','static_item':'static','macro_definition':'macro_rules','mod_item':'mod',
}

def _extract(tree, data, lines, elig, omit):
    units=[]
    def emit(node, kind, parent, owner, forced):
        if node.start_point.row in omit: return None
        attrs, docs=_leading(node)
        start_row=attrs[0].start_point.row if attrs else node.start_point.row
        end_row=max(start_row, _unit_end_row(data, node, kind))
        header, body=_header_body(data, lines, start_row, end_row, node, kind)
        name_header=_header_text(data, node) if kind in ('impl','trait') else ''
        name=_item_name(data, node, kind, name_header or header)
        units.append({'parent':parent,'kind':kind,'name':name,'owner':owner or '','visibility':_visibility(data, node, forced),
            'start':start_row+1,'end':end_row+1,'lines':[n for n in elig if start_row<n<=end_row+1],
            'doc':_doc_text(data, docs),'header':header,'body':body if kind not in ('trait','impl','mod') else ''})
        return len(units)-1
    def scan(container, parent, forced):
        owner=units[parent]['anchor'] if parent is not None and units[parent].get('anchor') else ''
        for child in container.children:
            kind=_KINDS.get(child.type)
            if child.type=='foreign_mod_item':
                if child.start_point.row in omit: continue
                decl=_child(child,'declaration_list')
                if decl: scan(decl, parent, None)
                continue
            if child.type=='expression_statement':
                if child.start_point.row in omit: continue
                inv=_child(child,'macro_invocation')
                if inv: emit(inv,'macro',parent,owner,forced)
                continue
            if child.type=='macro_invocation':
                emit(child,'macro',parent,owner,forced); continue
            if not kind or child.start_point.row in omit: continue
            if kind=='mod':
                ord_=emit(child,'mod',parent,'',None)
                decl=_child(child,'declaration_list')
                if decl and ord_ is not None: scan(decl, ord_, None)
                continue
            if kind in ('impl','trait'):
                anchor=_header_text(data, child)
                ord_=emit(child, kind, parent, '', None)
                if ord_ is not None: units[ord_]['anchor']=anchor
                decl=_child(child,'declaration_list')
                member='inherited' if kind=='trait' else ('trait-impl' if any(c.type=='for' for c in child.children) else None)
                if decl and ord_ is not None: scan(decl, ord_, member)
                continue
            emit(child, kind, parent, owner, forced)
    scan(tree.root_node, None, None)
    for i,unit in enumerate(units):
        unit['ord']=i; unit.pop('anchor', None)
    return units

def extract_units(data):
    if isinstance(data,str): data=data.encode()
    tree, lines, elig, omit=parse_source(data)
    return _extract(tree, data, lines, elig, omit)

def review_activity(con, today=None):
    # Count distinct eligible lines personally marked per baseline per local calendar day.
    now=datetime.now().astimezone() if today is None else today
    dates=[(now.date()-timedelta(days=i)).isoformat() for i in range(6,-1,-1)]
    seen={day:set() for day in dates}; masks={}
    rows=con.execute("SELECT baseline,path,start,end,created FROM events WHERE kind='human'").fetchall()
    for row in rows:
        day=datetime.fromisoformat(row['created']).replace(tzinfo=timezone.utc).astimezone(now.tzinfo).date().isoformat()
        if day not in seen: continue
        key=(row['baseline'],row['path'])
        if key not in masks:
            item=con.execute('SELECT eligible FROM files WHERE baseline=? AND path=?',key).fetchone()
            masks[key]=json.loads(item['eligible']) if item else []
        seen[day].update((row['baseline'],row['path'],line) for line in masks[key] if row['start']<=line<=row['end'])
    return [{'date':day,'lines':len(seen[day])} for day in dates]

def contiguous(lines):
    ranges=[]
    for n in sorted(set(lines)):
        if ranges and n==ranges[-1][1]+1: ranges[-1][1]=n
        else: ranges.append([n,n])
    return ranges

def signature_note(kind, name, note):
    if not isinstance(note,str): raise ValueError('Invalid note')
    tag='signature: %s %s'%(kind, name)
    if not note or note==tag or note.startswith(tag+'; '): return note or tag
    return '%s; %s'%(tag, note)

def present_units(units, marks):
    out=[]
    for u in units:
        state=unit_state(u['lines'], marks)
        out.append({**u,'state':state,'counted':state is not None})
    return out

def signature_counts(units, marks):
    total=human=agent=deferred=0
    for u in units:
        state=unit_state(u['lines'], marks)
        if state is None: continue
        total+=1
        if state=='human': human+=1
        elif state=='agent': agent+=1
        elif state=='deferred': deferred+=1
    return {'total':total,'human':human,'agent':agent,'deferred':deferred}

def _parse_ord(value):
    if isinstance(value,bool) or isinstance(value,str) and not value.isdigit(): raise ValueError('Invalid unit')
    if isinstance(value,int) or isinstance(value,str): return int(value)
    raise ValueError('Invalid unit')

def _unit_ords(x):
    if 'units' not in x or x.get('units') is None: return None
    raw=x['units']
    if isinstance(raw,str): raw=[part for part in raw.split(',') if part!='']
    if not isinstance(raw,(list,tuple)) or not raw: raise ValueError('Invalid units')
    ords=[]; seen=set()
    for value in raw:
        ord_=_parse_ord(value)
        if ord_ in seen: continue
        seen.add(ord_); ords.append(ord_)
    return ords

def _range_note(units, user_note):
    if len(units)==1: return signature_note(units[0]['kind'], units[0]['name'], user_note)
    tags='; '.join('signature: %s %s'%(unit['kind'], unit['name']) for unit in units)
    return '%s; %s'%(tags, user_note) if user_note else tags
