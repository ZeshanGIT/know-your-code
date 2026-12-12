import hashlib, json, os, sqlite3, subprocess, sys
from pathlib import Path
app=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(app))
from tests.test_service_engine import Fixture, git
root=Path(sys.argv[2])
if sys.argv[1]=='create':
    f=Fixture(str(root)); f.ctx['sources'][1]['exclude']=['**/*']
    config=root/'config.toml'; q=json.dumps
    sections=['version = 2','[service]','id = "service1"','data_dir = '+q(f.ctx['data_dir']),'snapshots = '+q(f.ctx['snapshot_root']),'[repositories.r1]','path = '+q(str(f.repos[0])),'[repositories.r2]','path = '+q(str(f.repos[1])),'[projects.project_a]','name = "Project A"','ledger_id = "ledger_a"','ledger = '+q(f.ctx['ledger_path'])]
    sources=[]
    for s in f.ctx['sources']:
        sources.append('{'+','.join(k+'='+q(s[v]) for k,v in [('id','id'),('repository','repository_id'),('development_ref','development_ref'),('review_ref','review_ref'),('include','include'),('exclude','exclude'),('line_policy','line_policy'),('structure','structure')])+'}')
    sections.append('sources = ['+','.join(sources)+']');config.write_text('\n'.join(sections)+'\n')
    f.ctx['config_path']=str(config);f.ctx['config_digest']=hashlib.sha256(config.read_bytes()).hexdigest();f.apply(f.preview())
    info={'config':str(config),'ledger':f.ctx['ledger_path'],'repos':[str(r) for r in f.repos],'data':f.ctx['data_dir']}
    (root/'fixture.json').write_text(json.dumps(info))
else:
    info=json.loads((root/'fixture.json').read_text()); con=sqlite3.connect(info['ledger'])
    dump='\n'.join(con.iterdump());con.close()
    refs=[git(Path(r),'show-ref') for r in info['repos']]
    print(json.dumps({'db':hashlib.sha256(dump.encode()).hexdigest(),'refs':refs}))
