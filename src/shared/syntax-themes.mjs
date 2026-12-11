// Syntax-only palette choices. Colors are adapted to the app's token roles;
// reader backgrounds and selection colors remain the app's own.
// VS Code: https://github.com/microsoft/vscode/tree/main/extensions/theme-defaults/themes
// Catppuccin: https://github.com/catppuccin/palette/blob/main/palette.json
// GitHub: https://github.com/primer/github-vscode-theme
// Gruvbox: https://github.com/morhetz/gruvbox/blob/master/colors/gruvbox.vim
// Gruvbox Material: https://github.com/sainnhe/gruvbox-material/blob/master/autoload/gruvbox_material.vim
export const DEFAULT_SYNTAX_THEME = 'vscode-plus';
export const SYNTAX_THEMES = Object.freeze([
  {id:'vscode-plus', label:'VS Code Plus'},
  {id:'catppuccin', label:'Catppuccin'},
  {id:'github', label:'GitHub'},
  {id:'gruvbox', label:'Gruvbox'},
  {id:'gruvbox-material', label:'Gruvbox Material'},
]);
export const SYNTAX_THEME_IDS = Object.freeze(SYNTAX_THEMES.map(theme => theme.id));
