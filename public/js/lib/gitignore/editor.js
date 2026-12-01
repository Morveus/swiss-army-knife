/* Gabarits `.gitignore` — éditeurs et environnements de développement.

   Données seules, d'après la collection publique `github/gitignore`, domaine
   public (CC0 1.0). Mise à jour manuelle : voir le README, section
   « Générateur de .gitignore ». */

export default {
  group: 'editor',
  templates: [
    {
      id: 'vscode',
      rules: [
        '.vscode/*',
        '!.vscode/settings.json',
        '!.vscode/tasks.json',
        '!.vscode/launch.json',
        '!.vscode/extensions.json',
        '!.vscode/*.code-snippets',
        '.history/',
        '*.vsix',
        '.vscode-test/',
      ],
    },
    {
      id: 'jetbrains',
      rules: [
        '.idea/',
        '*.iml',
        '*.ipr',
        '*.iws',
        'out/',
        'cmake-build-*/',
        'atlassian-ide-plugin.xml',
        '.idea_modules/',
        'fabric.properties',
      ],
    },
    {
      id: 'vim',
      rules: [
        '[._]*.s[a-v][a-z]',
        '[._]*.sw[a-p]',
        '[._]s[a-rt-v][a-z]',
        '[._]ss[a-gi-z]',
        '[._]sw[a-p]',
        'Session.vim',
        'Sessionx.vim',
        '.netrwhist',
        'tags',
        '*~',
      ],
    },
    {
      id: 'emacs',
      rules: [
        '*~',
        '\\#*\\#',
        '.\\#*',
        '*.elc',
        'auto-save-list',
        'tramp',
        '.org-id-locations',
        '*_archive',
        '.dir-locals.el',
      ],
    },
    {
      id: 'sublime',
      rules: [
        '*.sublime-workspace',
        '*.tmlanguage.cache',
        '*.tmPreferences.cache',
        '*.stTheme.cache',
        'sftp-config.json',
        'sftp-config-alt*.json',
        'Package Control.last-run',
        'Package Control.cache/',
      ],
    },
    {
      id: 'xcode',
      rules: [
        'xcuserdata/',
        '*.xcuserstate',
        '*.xcscmblueprint',
        '*.xccheckout',
        'DerivedData/',
        'build/',
        '*.moved-aside',
        '*.hmap',
        '*.ipa',
        '*.dSYM.zip',
        '*.dSYM',
      ],
    },
    {
      id: 'eclipse',
      rules: [
        '.metadata/',
        'bin/',
        'tmp/',
        '*.tmp',
        '*.bak',
        '.settings/',
        '.project',
        '.classpath',
        '.loadpath',
        '.recommenders/',
        '.apt_generated/',
        '.factorypath',
        '.springBeans',
      ],
    },
    {
      id: 'zed',
      rules: [
        '.zed/',
        '.zed_server/',
      ],
    },
  ],
};
