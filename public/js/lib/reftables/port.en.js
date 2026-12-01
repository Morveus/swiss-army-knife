/* Well-known ports, English. Pure data: no code here, only JSON behind an
   `export default` (see `lib/reftables.js`).

   Below 1024 a port is privileged: binding it needs root, or the
   `CAP_NET_BIND_SERVICE` capability. Above that, the number is a convention —
   nothing forces a service onto its usual port, and nothing stops something
   else from taking it. */

export default {
  "table": "port",
  "lang": "en",
  "groups": [
    {
      "id": "web",
      "rows": [
        { "id": "p80", "port": "80", "proto": "TCP", "name": "HTTP", "what": "Plain web traffic. Usually only there to redirect to 443." },
        { "id": "p443", "port": "443", "proto": "TCP/UDP", "name": "HTTPS", "what": "TLS web traffic. UDP too since HTTP/3, which runs over QUIC." },
        { "id": "p8080", "port": "8080", "proto": "TCP", "name": "HTTP alternate", "what": "The unprivileged HTTP port: application servers, proxies, Tomcat." },
        { "id": "p8443", "port": "8443", "proto": "TCP", "name": "HTTPS alternate", "what": "The unprivileged HTTPS port." },
        { "id": "p3128", "port": "3128", "proto": "TCP", "name": "Squid", "what": "The default port of the Squid caching proxy." },
        { "id": "p1080", "port": "1080", "proto": "TCP", "name": "SOCKS", "what": "SOCKS proxy. What `ssh -D` opens." }
      ]
    },
    {
      "id": "mail",
      "rows": [
        { "id": "p25", "port": "25", "proto": "TCP", "name": "SMTP", "what": "Server-to-server mail relay. Blocked outbound by most consumer ISPs." },
        { "id": "p587", "port": "587", "proto": "TCP", "name": "Submission", "what": "Where a mail client submits, with STARTTLS. This is the one to use." },
        { "id": "p465", "port": "465", "proto": "TCP", "name": "SMTPS", "what": "Submission with TLS from the first byte. Deprecated, then reinstated by RFC 8314." },
        { "id": "p110", "port": "110", "proto": "TCP", "name": "POP3", "what": "Mail retrieval, in the clear." },
        { "id": "p995", "port": "995", "proto": "TCP", "name": "POP3S", "what": "POP3 over TLS." },
        { "id": "p143", "port": "143", "proto": "TCP", "name": "IMAP", "what": "Mailbox access, in the clear or with STARTTLS." },
        { "id": "p993", "port": "993", "proto": "TCP", "name": "IMAPS", "what": "IMAP over TLS." }
      ]
    },
    {
      "id": "remote",
      "rows": [
        { "id": "p22", "port": "22", "proto": "TCP", "name": "SSH", "what": "Secure shell, and everything built on it: scp, sftp, tunnels, git." },
        { "id": "p23", "port": "23", "proto": "TCP", "name": "Telnet", "what": "Remote shell in the clear, password included. Survives only as a TCP probe." },
        { "id": "p21", "port": "21", "proto": "TCP", "name": "FTP", "what": "The FTP control channel; data goes over port 20 or a passive one." },
        { "id": "p990", "port": "990", "proto": "TCP", "name": "FTPS", "what": "FTP wrapped in TLS from the start." },
        { "id": "p3389", "port": "3389", "proto": "TCP", "name": "RDP", "what": "Windows remote desktop. Never expose it to the open internet." },
        { "id": "p5900", "port": "5900", "proto": "TCP", "name": "VNC", "what": "Remote screen. Display :1 is on 5901, and so on." }
      ]
    },
    {
      "id": "infra",
      "rows": [
        { "id": "p53", "port": "53", "proto": "UDP/TCP", "name": "DNS", "what": "Name resolution. TCP for answers over 512 bytes and for zone transfers." },
        { "id": "p853", "port": "853", "proto": "TCP", "name": "DNS over TLS", "what": "Encrypted DNS. DNS over HTTPS hides on 443 instead." },
        { "id": "p67", "port": "67", "proto": "UDP", "name": "DHCP server", "what": "The server side; the client answers on 68." },
        { "id": "p123", "port": "123", "proto": "UDP", "name": "NTP", "what": "Clock synchronisation." },
        { "id": "p161", "port": "161", "proto": "UDP", "name": "SNMP", "what": "Equipment monitoring; traps go to 162." },
        { "id": "p389", "port": "389", "proto": "TCP", "name": "LDAP", "what": "Directory access, in the clear or with STARTTLS." },
        { "id": "p636", "port": "636", "proto": "TCP", "name": "LDAPS", "what": "LDAP over TLS." },
        { "id": "p514", "port": "514", "proto": "UDP", "name": "Syslog", "what": "Remote logs, in the clear and with no delivery guarantee." },
        { "id": "p179", "port": "179", "proto": "TCP", "name": "BGP", "what": "Routing between autonomous systems." },
        { "id": "p1194", "port": "1194", "proto": "UDP", "name": "OpenVPN", "what": "The default OpenVPN port." },
        { "id": "p51820", "port": "51820", "proto": "UDP", "name": "WireGuard", "what": "The usual WireGuard port. UDP only, by design." }
      ]
    },
    {
      "id": "data",
      "rows": [
        { "id": "p3306", "port": "3306", "proto": "TCP", "name": "MySQL / MariaDB", "what": "The MySQL wire protocol." },
        { "id": "p5432", "port": "5432", "proto": "TCP", "name": "PostgreSQL", "what": "The PostgreSQL wire protocol." },
        { "id": "p1433", "port": "1433", "proto": "TCP", "name": "SQL Server", "what": "Microsoft SQL Server." },
        { "id": "p1521", "port": "1521", "proto": "TCP", "name": "Oracle", "what": "The Oracle listener." },
        { "id": "p6379", "port": "6379", "proto": "TCP", "name": "Redis", "what": "Redis and Valkey. No password by default: never expose it." },
        { "id": "p11211", "port": "11211", "proto": "TCP/UDP", "name": "memcached", "what": "Memory cache. Its UDP side has been used to amplify attacks." },
        { "id": "p27017", "port": "27017", "proto": "TCP", "name": "MongoDB", "what": "The MongoDB wire protocol." },
        { "id": "p9200", "port": "9200", "proto": "TCP", "name": "Elasticsearch", "what": "The HTTP API; nodes talk to each other on 9300." },
        { "id": "p5672", "port": "5672", "proto": "TCP", "name": "AMQP", "what": "RabbitMQ. Its management UI sits on 15672." },
        { "id": "p9092", "port": "9092", "proto": "TCP", "name": "Kafka", "what": "The Kafka broker." },
        { "id": "p2379", "port": "2379", "proto": "TCP", "name": "etcd", "what": "The etcd client API; peers use 2380." },
        { "id": "p1883", "port": "1883", "proto": "TCP", "name": "MQTT", "what": "Lightweight messaging for devices; 8883 for the TLS variant." }
      ]
    },
    {
      "id": "dev",
      "rows": [
        { "id": "p3000", "port": "3000", "proto": "TCP", "name": "Node / Rails", "what": "The unofficial default of local development servers." },
        { "id": "p5173", "port": "5173", "proto": "TCP", "name": "Vite", "what": "The Vite dev server." },
        { "id": "p8000", "port": "8000", "proto": "TCP", "name": "Python / Django", "what": "`python3 -m http.server` and `manage.py runserver`." },
        { "id": "p9229", "port": "9229", "proto": "TCP", "name": "Node inspector", "what": "The debugging port of `node --inspect`. It gives full code execution: keep it on the loopback." },
        { "id": "p2375", "port": "2375", "proto": "TCP", "name": "Docker API", "what": "The daemon without TLS. Exposing it hands over the machine as root; 2376 is the TLS variant." },
        { "id": "p6443", "port": "6443", "proto": "TCP", "name": "Kubernetes API", "what": "The API server of a cluster." },
        { "id": "p9090", "port": "9090", "proto": "TCP", "name": "Prometheus", "what": "The Prometheus server; its exporters usually sit on 9100 and up." }
      ]
    }
  ]
};
