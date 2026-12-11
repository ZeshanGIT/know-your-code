import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'collect-native-notices.py'
spec = importlib.util.spec_from_file_location('native_notices', SCRIPT)
notices = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = notices
spec.loader.exec_module(notices)


class NativeNoticePaths(unittest.TestCase):
    def test_parent_alias_is_canonicalized_and_output_remains_inside_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            physical = root / 'physical'
            physical.mkdir()
            alias = root / 'alias'
            alias.symlink_to(physical, target_is_directory=True)
            index = physical / 'THIRD_PARTY_NOTICES.md'
            index.write_text('notices', encoding='utf-8')
            requested = alias / 'third_party_licenses' / 'native'
            self.assertEqual(notices.native_output_path(index, requested), physical / 'third_party_licenses' / 'native')
            wrong = root / 'outside' / 'third_party_licenses' / 'native'
            with self.assertRaisesRegex(ValueError, 'Output must be'):
                notices.native_output_path(index, wrong)
            with self.assertRaisesRegex(ValueError, 'Output must be'):
                notices.native_output_path(index, alias / 'third_party_licenses' / 'elsewhere')
            (physical / 'third_party_licenses' / 'native').mkdir(parents=True)
            with self.assertRaisesRegex(ValueError, 'Refusing to overwrite'):
                notices.native_output_path(index, requested)

    def test_output_leaf_and_notice_parent_symlinks_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            bundle = Path(tmp).resolve() / 'bundle'
            bundle.mkdir()
            index = bundle / 'THIRD_PARTY_NOTICES.md'
            index.write_text('notices', encoding='utf-8')
            parent = bundle / 'third_party_licenses'
            parent.mkdir()
            (parent / 'native').symlink_to(bundle / 'missing', target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'Refusing to overwrite'):
                notices.native_output_path(index, parent / 'native')
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            bundle = root / 'bundle'
            bundle.mkdir()
            index = bundle / 'THIRD_PARTY_NOTICES.md'
            index.write_text('notices', encoding='utf-8')
            outside = root / 'outside'
            outside.mkdir()
            (bundle / 'third_party_licenses').symlink_to(outside, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'parent cannot be a symlink'):
                notices.native_output_path(index, bundle / 'third_party_licenses' / 'native')
