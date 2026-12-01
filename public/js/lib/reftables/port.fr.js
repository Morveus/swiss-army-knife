/* Ports bien connus, français. Données pures : aucun code ici, seulement du
   JSON derrière un `export default` (voir `lib/reftables.js`).

   En dessous de 1024, un port est privilégié : s'y attacher demande d'être
   root, ou de tenir la capacité `CAP_NET_BIND_SERVICE`. Au-dessus, le numéro
   n'est qu'une convention — rien n'oblige un service à son port habituel, et
   rien n'empêche autre chose de le prendre. */

export default {
  "table": "port",
  "lang": "fr",
  "groups": [
    {
      "id": "web",
      "rows": [
        { "id": "p80", "port": "80", "proto": "TCP", "name": "HTTP", "what": "Trafic web en clair. En général là uniquement pour rediriger vers 443." },
        { "id": "p443", "port": "443", "proto": "TCP/UDP", "name": "HTTPS", "what": "Trafic web sous TLS. En UDP aussi depuis HTTP/3, qui roule sur QUIC." },
        { "id": "p8080", "port": "8080", "proto": "TCP", "name": "HTTP alternatif", "what": "Le port HTTP non privilégié : serveurs applicatifs, mandataires, Tomcat." },
        { "id": "p8443", "port": "8443", "proto": "TCP", "name": "HTTPS alternatif", "what": "Le port HTTPS non privilégié." },
        { "id": "p3128", "port": "3128", "proto": "TCP", "name": "Squid", "what": "Le port par défaut du mandataire cache Squid." },
        { "id": "p1080", "port": "1080", "proto": "TCP", "name": "SOCKS", "what": "Mandataire SOCKS. Ce qu'ouvre `ssh -D`." }
      ]
    },
    {
      "id": "mail",
      "rows": [
        { "id": "p25", "port": "25", "proto": "TCP", "name": "SMTP", "what": "Relais de courrier entre serveurs. Bloqué en sortie par la plupart des fournisseurs grand public." },
        { "id": "p587", "port": "587", "proto": "TCP", "name": "Soumission", "what": "Là où un client dépose son courrier, avec STARTTLS. C'est celui-là qu'il faut utiliser." },
        { "id": "p465", "port": "465", "proto": "TCP", "name": "SMTPS", "what": "Dépôt sous TLS dès le premier octet. Déprécié, puis réhabilité par la RFC 8314." },
        { "id": "p110", "port": "110", "proto": "TCP", "name": "POP3", "what": "Relève du courrier, en clair." },
        { "id": "p995", "port": "995", "proto": "TCP", "name": "POP3S", "what": "POP3 sous TLS." },
        { "id": "p143", "port": "143", "proto": "TCP", "name": "IMAP", "what": "Accès à la boîte, en clair ou avec STARTTLS." },
        { "id": "p993", "port": "993", "proto": "TCP", "name": "IMAPS", "what": "IMAP sous TLS." }
      ]
    },
    {
      "id": "remote",
      "rows": [
        { "id": "p22", "port": "22", "proto": "TCP", "name": "SSH", "what": "Interpréteur distant sûr, et tout ce qui s'appuie dessus : scp, sftp, tunnels, git." },
        { "id": "p23", "port": "23", "proto": "TCP", "name": "Telnet", "what": "Interpréteur distant en clair, mot de passe compris. Ne survit que comme sonde TCP." },
        { "id": "p21", "port": "21", "proto": "TCP", "name": "FTP", "what": "Le canal de commande FTP ; les données passent par le port 20 ou un port passif." },
        { "id": "p990", "port": "990", "proto": "TCP", "name": "FTPS", "what": "FTP enveloppé dans TLS dès le départ." },
        { "id": "p3389", "port": "3389", "proto": "TCP", "name": "RDP", "what": "Bureau à distance Windows. À ne jamais exposer sur l'internet ouvert." },
        { "id": "p5900", "port": "5900", "proto": "TCP", "name": "VNC", "what": "Écran distant. L'affichage :1 est sur 5901, et ainsi de suite." }
      ]
    },
    {
      "id": "infra",
      "rows": [
        { "id": "p53", "port": "53", "proto": "UDP/TCP", "name": "DNS", "what": "Résolution de noms. En TCP pour les réponses de plus de 512 octets et les transferts de zone." },
        { "id": "p853", "port": "853", "proto": "TCP", "name": "DNS sur TLS", "what": "DNS chiffré. Le DNS sur HTTPS se cache sur 443, lui." },
        { "id": "p67", "port": "67", "proto": "UDP", "name": "Serveur DHCP", "what": "Le côté serveur ; le client répond sur 68." },
        { "id": "p123", "port": "123", "proto": "UDP", "name": "NTP", "what": "Synchronisation d'horloge." },
        { "id": "p161", "port": "161", "proto": "UDP", "name": "SNMP", "what": "Supervision d'équipements ; les alertes partent vers 162." },
        { "id": "p389", "port": "389", "proto": "TCP", "name": "LDAP", "what": "Accès à l'annuaire, en clair ou avec STARTTLS." },
        { "id": "p636", "port": "636", "proto": "TCP", "name": "LDAPS", "what": "LDAP sous TLS." },
        { "id": "p514", "port": "514", "proto": "UDP", "name": "Syslog", "what": "Journaux distants, en clair et sans garantie de remise." },
        { "id": "p179", "port": "179", "proto": "TCP", "name": "BGP", "what": "Routage entre systèmes autonomes." },
        { "id": "p1194", "port": "1194", "proto": "UDP", "name": "OpenVPN", "what": "Le port OpenVPN par défaut." },
        { "id": "p51820", "port": "51820", "proto": "UDP", "name": "WireGuard", "what": "Le port WireGuard habituel. UDP seulement, par conception." }
      ]
    },
    {
      "id": "data",
      "rows": [
        { "id": "p3306", "port": "3306", "proto": "TCP", "name": "MySQL / MariaDB", "what": "Le protocole de MySQL." },
        { "id": "p5432", "port": "5432", "proto": "TCP", "name": "PostgreSQL", "what": "Le protocole de PostgreSQL." },
        { "id": "p1433", "port": "1433", "proto": "TCP", "name": "SQL Server", "what": "Microsoft SQL Server." },
        { "id": "p1521", "port": "1521", "proto": "TCP", "name": "Oracle", "what": "L'écouteur Oracle." },
        { "id": "p6379", "port": "6379", "proto": "TCP", "name": "Redis", "what": "Redis et Valkey. Sans mot de passe par défaut : à ne jamais exposer." },
        { "id": "p11211", "port": "11211", "proto": "TCP/UDP", "name": "memcached", "what": "Cache mémoire. Son côté UDP a servi à amplifier des attaques." },
        { "id": "p27017", "port": "27017", "proto": "TCP", "name": "MongoDB", "what": "Le protocole de MongoDB." },
        { "id": "p9200", "port": "9200", "proto": "TCP", "name": "Elasticsearch", "what": "L'API HTTP ; les nœuds se parlent sur 9300." },
        { "id": "p5672", "port": "5672", "proto": "TCP", "name": "AMQP", "what": "RabbitMQ. Son interface d'administration est sur 15672." },
        { "id": "p9092", "port": "9092", "proto": "TCP", "name": "Kafka", "what": "Le courtier Kafka." },
        { "id": "p2379", "port": "2379", "proto": "TCP", "name": "etcd", "what": "L'API cliente d'etcd ; les pairs utilisent 2380." },
        { "id": "p1883", "port": "1883", "proto": "TCP", "name": "MQTT", "what": "Messagerie légère pour objets connectés ; 8883 pour la variante TLS." }
      ]
    },
    {
      "id": "dev",
      "rows": [
        { "id": "p3000", "port": "3000", "proto": "TCP", "name": "Node / Rails", "what": "Le défaut officieux des serveurs de développement locaux." },
        { "id": "p5173", "port": "5173", "proto": "TCP", "name": "Vite", "what": "Le serveur de développement de Vite." },
        { "id": "p8000", "port": "8000", "proto": "TCP", "name": "Python / Django", "what": "`python3 -m http.server` et `manage.py runserver`." },
        { "id": "p9229", "port": "9229", "proto": "TCP", "name": "Inspecteur Node", "what": "Le port de débogage de `node --inspect`. Il donne l'exécution de code : à garder sur la boucle locale." },
        { "id": "p2375", "port": "2375", "proto": "TCP", "name": "API Docker", "what": "Le démon sans TLS. L'exposer, c'est céder la machine en root ; 2376 est la variante TLS." },
        { "id": "p6443", "port": "6443", "proto": "TCP", "name": "API Kubernetes", "what": "Le serveur d'API d'une grappe." },
        { "id": "p9090", "port": "9090", "proto": "TCP", "name": "Prometheus", "what": "Le serveur Prometheus ; ses exporteurs sont en général sur 9100 et au-dessus." }
      ]
    }
  ]
};
