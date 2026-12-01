/* Gabarits `.gitignore` — systèmes et fichiers d'ambiance.

   Données seules, d'après la collection publique `github/gitignore`, domaine
   public (CC0 1.0). Mise à jour manuelle : voir le README, section
   « Générateur de .gitignore ». */

export default {
  group: 'system',
  templates: [
    {
      id: 'macos',
      rules: [
        '.DS_Store',
        '.AppleDouble',
        '.LSOverride',
        'Icon',
        '._*',
        '.DocumentRevisions-V100',
        '.fseventsd',
        '.Spotlight-V100',
        '.TemporaryItems',
        '.Trashes',
        '.VolumeIcon.icns',
        '.com.apple.timemachine.donotpresent',
        '.AppleDB',
        '.AppleDesktop',
        'Network Trash Folder',
        'Temporary Items',
        '.apdisk',
      ],
    },
    {
      id: 'windows',
      rules: [
        'Thumbs.db',
        'Thumbs.db:encryptable',
        'ehthumbs.db',
        'ehthumbs_vista.db',
        '*.stackdump',
        '[Dd]esktop.ini',
        '$RECYCLE.BIN/',
        '*.lnk',
        '*.cab',
        '*.msi',
        '*.msix',
        '*.msm',
        '*.msp',
      ],
    },
    {
      id: 'linux',
      rules: [
        '*~',
        '.fuse_hidden*',
        '.directory',
        '.Trash-*',
        '.nfs*',
      ],
    },
    {
      id: 'archives',
      rules: [
        '*.7z',
        '*.dmg',
        '*.gz',
        '*.iso',
        '*.jar',
        '*.rar',
        '*.tar',
        '*.zip',
        '*.tgz',
        '*.bz2',
        '*.xz',
      ],
    },
    {
      id: 'backup',
      rules: [
        '*.bak',
        '*.tmp',
        '*.temp',
        '*.swp',
        '*.swo',
        '*.orig',
        '*.rej',
        '*~',
        '.~lock.*',
        '*.old',
        'core.[0-9]*',
      ],
    },
    {
      id: 'dotenv',
      rules: [
        '.env',
        '.env.*',
        '!.env.example',
        '!.env.sample',
        '.envrc',
        '.direnv/',
        '*.pem',
        '*.key',
        'secrets.yml',
        'secrets.yaml',
      ],
    },
  ],
};
