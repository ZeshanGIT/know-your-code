import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import engine

FIXTURE='''/// docs for foo
#[inline]
pub fn foo<T>(x: T) -> T
where
    T: Clone,
{
    x.clone()
}
fn len(&self) -> usize { self.0.len() }
pub(crate) struct Point { x: i32 }
enum E { A, B(i32) }
union U { a: u32 }
pub trait Tr {
    /// method doc
    fn method(&self) -> i32;
    type Item;
    const N: i32;
}
impl Tr for Point {
    fn method(&self) -> i32 { 1 }
    type Item = i32;
    const N: i32 = 1;
}
impl Point {
    pub fn new() -> Self { Self { x: 0 } }
}
type Alias = i32;
const C: i32 = 1;
const BIG: &str = "hello
world";
static S: i32 = 1;
#[macro_export]
macro_rules! make {
    () => {};
}
make!(generated);
#[cfg(test)]
fn hidden() {}
#[cfg(all(windows, test))]
mod tests_mod { fn inside() {} }
mod inner { pub(super) fn nested() {} }
mod bare;
extern "C" { fn foreign(x: i32); }
pub(in crate::a) fn scoped() {}
use std::io;
'''

def by_name(units, name, kind=None):
    found=[u for u in units if u['name']==name and (kind is None or u['kind']==kind)]
    assert found, name
    return found[0]

class ExtractTests(unittest.TestCase):
    def test_each_kind_nesting_docs_where_and_one_line(self):
        units=engine.extract_units(FIXTURE)
        kinds={u['kind'] for u in units}
        self.assertTrue({'function','signature','struct','enum','union','trait','impl','type','const','static','macro_rules','macro','mod'}<=kinds)
        foo=by_name(units,'foo')
        self.assertEqual(foo['visibility'],'pub')
        self.assertEqual(foo['doc'],'docs for foo')
        self.assertNotIn(1,foo['lines'])
        self.assertIn(3,foo['lines']); self.assertIn(6,foo['lines'])
        self.assertNotIn(7,foo['lines'])
        self.assertTrue(foo['body'])
        self.assertIn('where',foo['header']); self.assertIn('{ …',foo['header'])
        one=by_name(units,'len')
        self.assertEqual(one['lines'],[one['start']])
        self.assertIn('{ … }',one['header']); self.assertIn('self.0.len()',one['body'])
        self.assertEqual(by_name(units,'Point','struct')['visibility'],'pub(crate)')
        self.assertEqual(by_name(units,'E')['kind'],'enum')
        self.assertEqual(by_name(units,'U')['kind'],'union')
        method=by_name(units,'method','signature')
        self.assertEqual(method['visibility'],'inherited')
        self.assertEqual(method['owner'],'pub trait Tr')
        self.assertEqual(method['doc'],'method doc')
        self.assertEqual(method['parent'],by_name(units,'Tr')['ord'])
        impl_method=by_name(units,'method','function')
        self.assertEqual(impl_method['visibility'],'trait-impl')
        self.assertEqual(impl_method['owner'],'impl Tr for Point')
        self.assertEqual(by_name(units,'new')['visibility'],'pub')
        self.assertEqual(by_name(units,'Alias')['kind'],'type')
        self.assertEqual(by_name(units,'C')['lines'],[by_name(units,'C')['start']])
        big=by_name(units,'BIG')
        self.assertEqual(big['lines'],[big['start']])
        self.assertTrue(big['body']); self.assertNotIn(big['start']+1,big['lines'])
        self.assertEqual(by_name(units,'make','macro_rules')['kind'],'macro_rules')
        self.assertEqual(by_name(units,'make','macro')['lines'],[by_name(units,'make','macro')['start']])
        self.assertFalse(any(u['name']=='hidden' or u['name']=='inside' for u in units))
        self.assertEqual(by_name(units,'nested')['visibility'],'pub(super)')
        self.assertEqual(by_name(units,'nested')['parent'],by_name(units,'inner')['ord'])
        self.assertEqual(by_name(units,'bare')['kind'],'mod')
        self.assertEqual(by_name(units,'foreign')['kind'],'signature')
        self.assertEqual(engine.visibility_key(by_name(units,'scoped')['visibility']),'pub(in …)')
        self.assertFalse(any(u['name']=='io' or u['kind']=='use' for u in units))
    def test_status_derivation(self):
        self.assertIsNone(engine.unit_state([],{}))
        self.assertEqual(engine.unit_state([1,2],{1:'human',2:'human'}),'human')
        self.assertEqual(engine.unit_state([1,2],{1:'human',2:'agent'}),'agent')
        self.assertEqual(engine.unit_state([1],{1:'deferred'}),'deferred')
        self.assertEqual(engine.unit_state([1,2],{}),'pending')
        self.assertEqual(engine.unit_state([1,2],{1:'human'}),'partial')

class ExtractionEdgeTests(unittest.TestCase):
    def unit(self, src, name):
        return next(u for u in engine.extract_units(src) if u['name']==name)
    def test_attribute_separated_by_a_comment_is_credited(self):
        u=self.unit('#[allow(dead_code)]\n// why\n/// docs\npub fn f() {\n    body();\n}\n','f')
        self.assertEqual(u['lines'],[1,4])
        self.assertEqual(u['doc'],'docs')
    def test_const_value_on_the_next_line_is_not_credited(self):
        u=self.unit('const HEADER: &str =\n    "a,b,c";\n','HEADER')
        self.assertEqual(u['lines'],[1])
    def test_paren_macro_rules_credits_only_the_header(self):
        u=self.unit('macro_rules! paren (\n    () => { 1 };\n);\n','paren')
        self.assertEqual(u['lines'],[1])
    def test_multi_line_signature_credits_header_but_not_body(self):
        src='pub fn g(\n    a: u32,\n) -> Result<\n    u32,\n    E,\n> {\n    Ok(a)\n}\n'
        self.assertEqual(self.unit(src,'g')['lines'],[1,2,3,4,5,6])

if __name__ == '__main__':
    unittest.main()
