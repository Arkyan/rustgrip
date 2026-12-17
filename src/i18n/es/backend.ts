/** Messages of the Rust side (src/i18n.ts, translateBackend): the exact ones, then the patterns,
 *  whose key is the English text with $1, $2... for the parts the pattern captures. */
export default {
  // MongoDB
  "This is a MongoDB connection: SQL features don't apply to it": "Esta es una conexión MongoDB: las funciones SQL no se aplican a ella",
  "This isn't a MongoDB connection": "Esta no es una conexión MongoDB",
  "MongoDB connections don't open SQL sessions": "Las conexiones MongoDB no abren sesiones SQL",
  "The document changed meanwhile: reload it and edit it again": "El documento ha cambiado mientras tanto: recárgalo y vuelve a editarlo",
  "The document no longer exists": "El documento ya no existe",
  "The document has no _id": "El documento no tiene _id",
  "The _id of a document can't change: insert a copy with the new _id and delete this one":
    "El _id de un documento no puede cambiar: inserta una copia con el nuevo _id y elimina este",
  "The _id index can't be dropped": "El índice _id no se puede eliminar",
  "An index needs at least one key": "Un índice necesita al menos una clave",
  "Stopped: the operation was killed on the server": "Detenido: la operación se ha finalizado en el servidor",
  "These results are no longer available: run the statement again": "Estos resultados ya no están disponibles: vuelve a ejecutar la instrucción",
  "Invalid MongoDB URI": "URI de MongoDB no válida",
  "Set the CA file and the client certificate in the TLS fields, not in the URI": "Indica el archivo de CA y el certificado de cliente en los campos TLS, no en la URI",
  "Proxy options of the URI aren't supported (use an SSH tunnel)": "No se admiten las opciones de proxy de la URI (usa un túnel SSH)",
  "A mongodb+srv:// URI can't go through an SSH tunnel: give one server's host and port instead":
    "Una URI mongodb+srv:// no puede pasar por un túnel SSH: indica en su lugar el host y el puerto de un servidor",
  // Redis
  "Timed out connecting to Redis (a server that only accepts TLS does this when TLS is off)":
    "Tiempo de espera agotado al conectar con Redis (es lo que hace un servidor que solo acepta TLS cuando TLS está desactivado)",
  "The Redis database is a number (0 to 15 on a default server)": "La base de datos Redis es un número (de 0 a 15 en un servidor con la configuración por defecto)",
  "This is a Redis connection: SQL features don't apply to it": "Esta es una conexión Redis: las funciones SQL no se aplican a ella",
  "This isn't a Redis connection": "Esta no es una conexión Redis",
  "Redis connections don't open SQL sessions": "Las conexiones Redis no abren sesiones SQL",
  "The key no longer exists": "La clave ya no existe",
  "The key name can't be empty": "El nombre de la clave no puede estar vacío",
  "The time to live must be more than 0": "El tiempo de vida debe ser mayor que 0",
  "The list changed meanwhile: refresh it and try again": "La lista ha cambiado mientras tanto: actualízala y vuelve a intentarlo",
  "The key changed meanwhile: refresh it and try again": "La clave ha cambiado mientras tanto: actualízala y vuelve a intentarlo",
  "A stream entry needs at least one field": "Una entrada de stream necesita al menos un campo",
  "Invalid base64 value": "Valor base64 no válido",
  "Unbalanced quotes in the command": "Comillas sin cerrar en el comando",
  "Stopped: the console's connection was closed (it reconnects on the next command)":
    "Detenido: se ha cerrado la conexión de la consola (se vuelve a conectar con el siguiente comando)",
  "SQLite over SSH needs the SSH server's settings": "SQLite vía SSH necesita la configuración del servidor SSH",
  "Query cancelled. Stopping a query ends the remote sqlite3 process: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings were reset. The next query starts a new one.":
    "Consulta cancelada. Detener una consulta termina el proceso sqlite3 remoto: se ha revertido la transacción abierta, y se han restablecido las tablas temporales, las bases de datos adjuntadas con ATTACH y los ajustes PRAGMA. La siguiente consulta inicia uno nuevo.",
  "The SSH server didn't run the sqlite3 launcher in time (20 s)": "El servidor SSH no ha ejecutado el lanzador de sqlite3 a tiempo (20 s)",
  "Enter the path of the database file on the server": "Introduce la ruta del archivo de base de datos en el servidor",
  "The path of the database file can't contain line breaks": "La ruta del archivo de base de datos no puede contener saltos de línea",
  "The path names the home folder: add the database file's name": "La ruta indica la carpeta personal: añade el nombre del archivo de base de datos",
  "Only ~/ (your own home folder) is understood in the path: write the full path instead":
    "En la ruta solo se entiende ~/ (tu propia carpeta personal): escribe la ruta completa",
  "The path names a folder: add the database file's name": "La ruta indica una carpeta: añade el nombre del archivo de base de datos",
  "SQL sent over SSH can't contain NUL characters": "El SQL enviado vía SSH no puede contener caracteres NUL",
  "sqlite3 dot-commands (.tables, .schema...) aren't available here: use SQL (e.g. SELECT name FROM sqlite_master)":
    "Los comandos con punto de sqlite3 (.tables, .schema...) no están disponibles aquí: usa SQL (p. ej. SELECT name FROM sqlite_master)",
  "Not connected": "No conectado",
  "Unknown connection": "Conexión desconocida",
  "No SQLite file selected": "No se ha seleccionado ningún archivo SQLite",
  "Virtual tables can't be rebuilt": "Las tablas virtuales no se pueden reconstruir",
  "Can't rebuild this table: no column is left to copy": "No se puede reconstruir esta tabla: no queda ninguna columna que copiar",
  "Table rebuilds are for SQLite": "La reconstrucción de tablas es solo para SQLite",
  "The primary key index can't be dropped from here.": "El índice de clave primaria no se puede eliminar desde aquí.",
  "Cannot target a row without a primary key": "No se puede identificar una fila sin clave primaria",
  "RustGrip only reads and writes files chosen in its file dialogs":
    "RustGrip solo lee y escribe archivos elegidos en sus cuadros de diálogo de archivos",
  "File is larger than 50 MB": "El archivo supera los 50 MB",
  "The file isn't UTF-8 text": "El archivo no es texto UTF-8",
  "Export path must be absolute": "La ruta de exportación debe ser absoluta",
  "Map at least one CSV column to a table column": "Asigna al menos una columna del CSV a una columna de la tabla",
  "The delimiter must be a single character": "El separador debe ser un solo carácter",
  "No such table or view": "No existe esa tabla o vista",
  "Folder name can't be empty": "El nombre de la carpeta no puede estar vacío",
  "No SSH agent is running: start the OpenSSH Authentication Agent service or Pageant":
    "No hay ningún agente SSH en ejecución: inicia el servicio «OpenSSH Authentication Agent» o Pageant",
  "No SSH agent is running: SSH_AUTH_SOCK doesn't lead to one": "No hay ningún agente SSH en ejecución: SSH_AUTH_SOCK no lleva a ninguno",
  "No SSH agent found: SSH_AUTH_SOCK isn't set": "No se ha encontrado ningún agente SSH: SSH_AUTH_SOCK no está definido",
  "The SSH agent holds no keys: add one with ssh-add": "El agente SSH no contiene ninguna clave: añade una con ssh-add",
  "This result is no longer open: run the query again to get more rows":
    "Este resultado ya no está abierto: vuelve a ejecutar la consulta para obtener más filas",
  "The query stopped unexpectedly": "La consulta se ha detenido de forma inesperada",
  "Query cancelled": "Consulta cancelada",
  "Nothing to explain: put the cursor on a statement": "Nada que explicar: coloca el cursor en una instrucción",
  "Explain works on one statement: put the cursor on it or select only that statement":
    "Explicar funciona con una sola instrucción: coloca el cursor en ella o selecciona solo esa instrucción",
  "SQLite has no EXPLAIN ANALYZE: use Explain without Analyze": "SQLite no tiene EXPLAIN ANALYZE: usa Explicar sin Analizar",
  "Analyze runs the statement, and MySQL / MariaDB can't always undo a write (MyISAM tables, implicit commits): only SELECT statements are analyzed there. Use Explain without Analyze for this one.":
    "Analizar ejecuta la instrucción, y MySQL / MariaDB no siempre pueden deshacer una escritura (tablas MyISAM, confirmaciones implícitas): allí solo se analizan las instrucciones SELECT. Usa Explicar sin Analizar para esta.",
  "A client certificate needs its private key: choose the client key too":
    "Un certificado de cliente necesita su clave privada: elige también la clave de cliente",
  "A client key needs its certificate: choose the client certificate too":
    "Una clave de cliente necesita su certificado: elige también el certificado de cliente",
  "The client key doesn't match the client certificate": "La clave de cliente no corresponde al certificado de cliente",
  "The client key's type isn't supported (use RSA, ECDSA or Ed25519)": "No se admite el tipo de la clave de cliente (usa RSA, ECDSA o Ed25519)",
  '"Verify full" can\'t check the host name through an SSH tunnel (the server is reached as 127.0.0.1). Use "Verify CA": the tunnel already encrypts the traffic up to the SSH server.':
    "«Verificar certificado + nombre de host» no puede comprobar el nombre de host a través de un túnel SSH (al servidor se llega como 127.0.0.1). Usa «Verificar el certificado»: el túnel ya cifra el tráfico hasta el servidor SSH.",

  // Console transactions
  "The transaction had failed (an error aborted it), so it was rolled back: nothing was committed":
    "La transacción había fallado (un error la interrumpió), así que se revirtió: no se confirmó nada",
  "The console's transaction failed (an error aborted it): roll it back before saving":
    "La transacción de la consola ha fallado (un error la interrumpió): reviértela antes de guardar",
  // Query parameters
  "A value contains a NUL character (\\0), which Postgres text can't hold":
    "Un valor contiene un carácter NUL (\\0), que el texto de Postgres no puede contener",
  // Data compare
  "Comparison cancelled": "Comparación cancelada",
  "Pick the key columns that match the rows of both tables": "Elige las columnas de clave que emparejan las filas de las dos tablas",
  "This comparison is no longer available: compare again": "Esta comparación ya no está disponible: vuelve a comparar",
  "The tables of one sync script must all be on the same target connection": "Las tablas de un script de sincronización deben estar todas en la misma conexión de destino",

  // Patterns
  // Data compare
  "The key isn't unique in the source table $1: two rows have the same key. Pick other key columns.":
    "La clave no es única en la tabla de origen $1: dos filas tienen la misma clave. Elige otras columnas de clave.",
  "The key isn't unique in the target table $1: two rows have the same key. Pick other key columns.":
    "La clave no es única en la tabla de destino $1: dos filas tienen la misma clave. Elige otras columnas de clave.",
  "The rows of the source table $1 didn't come in key order, so they can't be compared.":
    "Las filas de la tabla de origen $1 no han llegado en el orden de la clave, así que no se pueden comparar.",
  "The rows of the target table $1 didn't come in key order, so they can't be compared.":
    "Las filas de la tabla de destino $1 no han llegado en el orden de la clave, así que no se pueden comparar.",
  "The key column $1 isn't in both tables": "La columna de clave $1 no está en las dos tablas",
  "Table $1 not found": "No se ha encontrado la tabla $1",
  "Not every differing row of $1 was kept: save the full script to a file instead":
    "No se han conservado todas las filas diferentes de $1: guarda en su lugar el script completo en un archivo",
  "A statement on $1 changed $2 rows instead of 1 (the target changed since the comparison?). Nothing was changed: compare again.":
    "Una instrucción sobre $1 ha modificado $2 filas en lugar de 1 (¿ha cambiado el destino desde la comparación?). No se ha modificado nada: vuelve a comparar.",
  "Updating a sequence failed: $1. Nothing was changed.": "Error al actualizar una secuencia: $1. No se ha modificado nada.",
  "Its key column $1 is compared by value with the other table's, of another type: its values here must all be written the same way (dates as YYYY-MM-DD HH:MM:SS).":
    "Su columna de clave $1 se compara por valor con la de la otra tabla, de otro tipo: aquí todos sus valores deben estar escritos de la misma forma (las fechas como AAAA-MM-DD HH:MM:SS).",
  "Statement $1 failed: $2. Nothing was changed.":
    "La instrucción $1 ha fallado: $2. No se ha modificado nada.",
  "Statement $1 of $2 failed: $3. The $4 statement(s) before it were already applied (MySQL can't roll back DDL).":
    "La instrucción $1 de $2 ha fallado: $3. Las $4 instrucciones anteriores ya se han aplicado (MySQL no puede revertir DDL).",
  "Row $1 failed: $2. Nothing was saved.":
    "La fila $1 ha fallado: $2. No se ha guardado nada.",
  "A row $1 matched $2 rows instead of 1 (row changed or deleted meanwhile?). Nothing was saved.":
    "Una fila $1 ha coincidido con $2 filas en lugar de 1 (¿se ha modificado o eliminado mientras tanto?). No se ha guardado nada.",
  "Lines $1–$2: $3. Nothing was imported.":
    "Líneas $1–$2: $3. No se ha importado nada.",
  "SSH host key for $1 has CHANGED (expected $2, got $3). Refusing to connect: this could be a man-in-the-middle attack.":
    "La clave de host SSH de $1 ha CAMBIADO (se esperaba $2, se ha recibido $3). Conexión rechazada: podría tratarse de un ataque de intermediario.",
  "SSH authentication failed for $1":
    "Error de autenticación SSH para $1",
  "None of the SSH agent's keys was accepted for $1":
    "No se ha aceptado ninguna clave del agente SSH para $1",
  "The jump host can't reach the SSH server $1 ($2)":
    "El host de salto no puede llegar al servidor SSH $1 ($2)",
  "The SSH key $1 is protected by a passphrase: enter it in \"Key passphrase\"":
    "La clave SSH $1 está protegida con una frase de contraseña: introdúcela en «Frase de contraseña de la clave»",
  "Can't decrypt the SSH key $1: wrong passphrase? ($2)":
    "No se puede descifrar la clave SSH $1: ¿frase de contraseña incorrecta? ($2)",
  "Can't read the SSH key $1: $2":
    "No se puede leer la clave SSH $1: $2",
  "SSH key: $1":
    "Clave SSH: $1",
  "Can't read the client certificate $1: $2":
    "No se puede leer el certificado de cliente $1: $2",
  "Can't read the client key $1: $2":
    "No se puede leer la clave de cliente $1: $2",
  "$1 isn't a PEM certificate (-----BEGIN CERTIFICATE-----)":
    "$1 no es un certificado PEM (-----BEGIN CERTIFICATE-----)",
  "$1 isn't a PEM private key (PKCS#8, RSA or EC)":
    "$1 no es una clave privada PEM (PKCS#8, RSA o EC)",
  "The client key $1 is protected by a passphrase, which RustGrip can't use. Save a copy without it ($2) and keep that file private.":
    "La clave de cliente $1 está protegida con una frase de contraseña, que RustGrip no puede usar. Guarda una copia sin ella ($2) y mantén ese archivo privado.",
  "The server rejected the client certificate ($1)":
    "El servidor ha rechazado el certificado de cliente ($1)",
  "CSV: $1":
    "CSV: $1",
  "The key is now a $1, not a $2":
    "La clave ahora es de tipo $1, no $2",
  "A key named \"$1\" already exists":
    "Ya existe una clave llamada «$1»",
  "Unknown key type: $1":
    "Tipo de clave desconocido: $1",
  "Invalid stream id: $1":
    "Id de stream no válido: $1",
  "\"$1\" isn't a number":
    "«$1» no es un número",
  "\"$1\" isn't a valid host name":
    "«$1» no es un nombre de host válido",
  "Can't read the CA certificate $1: $2":
    "No se puede leer el certificado de CA $1: $2",
  "Invalid CA certificate $1: $2":
    "Certificado de CA no válido $1: $2",
  "Can't read the client certificate: $1":
    "No se puede leer el certificado de cliente: $1",
  "Connection lost: $1. The console reconnects on the next command (SELECT, MULTI and the other session state start over).":
    "Conexión perdida: $1. La consola se vuelve a conectar con el siguiente comando (SELECT, MULTI y el resto del estado de la sesión empiezan de cero).",
  "Statement $1 failed: $2":
    "La instrucción $1 ha fallado: $2",
  "Can't reach the MongoDB server: $1":
    "No se puede acceder al servidor MongoDB: $1",
  "Can't reach the MongoDB server ($1)":
    "No se puede acceder al servidor MongoDB ($1)",
  "Authentication failed: $1":
    "Error de autenticación: $1",
  "Invalid database name: $1":
    "Nombre de base de datos no válido: $1",
  "Invalid port in the URI: $1":
    "Puerto no válido en la URI: $1",
  "Line $1, column $2: $3":
    "Línea $1, columna $2: $3",
  "$1() isn't supported (the console isn't a JavaScript shell)":
    "$1() no se admite (la consola no es un shell de JavaScript)",
  "$1() isn't supported in the console":
    "$1() no se admite en la consola",
  "SQLite over SSH: the sqlite3 process on the server ended ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite vía SSH: el proceso sqlite3 del servidor ha terminado ($1). La sesión se volverá a abrir con la siguiente consulta: se ha revertido la transacción abierta, y se han perdido las tablas temporales, las bases de datos adjuntadas con ATTACH y los ajustes PRAGMA.",
  "SQLite over SSH: the SSH connection was lost ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite vía SSH: se ha perdido la conexión SSH ($1). La sesión se volverá a abrir con la siguiente consulta: se ha revertido la transacción abierta, y se han perdido las tablas temporales, las bases de datos adjuntadas con ATTACH y los ajustes PRAGMA.",
  "SQLite over SSH: the connection or the server's sqlite3 process was lost. The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite vía SSH: se ha perdido la conexión o el proceso sqlite3 del servidor. La sesión se volverá a abrir con la siguiente consulta: se ha revertido la transacción abierta, y se han perdido las tablas temporales, las bases de datos adjuntadas con ATTACH y los ajustes PRAGMA.",
  "The sqlite3 command-line tool isn't installed on the server (or isn't in the PATH of $1). PHP's pdo_sqlite doesn't include it. Install it (Debian / Ubuntu: sudo apt install sqlite3, RHEL / Fedora: sudo dnf install sqlite, Alpine: apk add sqlite), or give the path of a sqlite3 binary in \"sqlite3 binary\".":
    "La herramienta de línea de comandos sqlite3 no está instalada en el servidor (o no está en el PATH de $1). El pdo_sqlite de PHP no la incluye. Instálala (Debian / Ubuntu: sudo apt install sqlite3, RHEL / Fedora: sudo dnf install sqlite, Alpine: apk add sqlite), o indica la ruta de un binario sqlite3 en «Binario sqlite3».",
  "$1 wasn't found on the server (or isn't executable by $2)":
    "No se ha encontrado $1 en el servidor (o $2 no puede ejecutarlo)",
  "sqlite3 $1 on the server is too old: RustGrip needs $2 or later (install a newer sqlite3, or give the path of one in \"sqlite3 binary\")":
    "sqlite3 $1 en el servidor es demasiado antiguo: RustGrip necesita la $2 o posterior (instala un sqlite3 más reciente, o indica la ruta de uno en «Binario sqlite3»)",
  "$1 is a folder on the server, not a database file":
    "$1 es una carpeta en el servidor, no un archivo de base de datos",
  "$1 doesn't exist on the server. Check the path, or tick \"Create the database file if it doesn't exist\" to start a new database there.":
    "$1 no existe en el servidor. Comprueba la ruta, o marca «Crear el archivo de base de datos si no existe» para empezar ahí una base de datos nueva.",
  "$1 doesn't exist, and $2 can't create it: the folder $3 isn't writable":
    "$1 no existe, y $2 no puede crearlo: no se puede escribir en la carpeta $3",
  "$1 isn't readable by $2 (check its owner and permissions with ls -l on the server)":
    "$2 no puede leer $1 (comprueba su propietario y sus permisos con ls -l en el servidor)",
  "Can't read $1 as a SQLite database: $2":
    "No se puede leer $1 como base de datos SQLite: $2",
  "Couldn't start sqlite3 on the server: $1":
    "No se ha podido iniciar sqlite3 en el servidor: $1",
  "No answer from the SSH server $1 within $2 s":
    "Sin respuesta del servidor SSH $1 en $2 s",
  "$1: another process (the application?) kept the database locked for more than $2 s. Try again.":
    "$1: otro proceso (¿la aplicación?) ha mantenido la base de datos bloqueada durante más de $2 s. Vuelve a intentarlo.",
  "No value for parameter ?$1":
    "No hay valor para el parámetro ?$1",
  "Can't rebuild this table: its SQL couldn't be read ($1)":
    "No se puede reconstruir esta tabla: no se ha podido leer su SQL ($1)",
  "Unknown column \"$1\"":
    "Columna «$1» desconocida",
  "\"$1\" is a generated column: its definition can't be changed here":
    "«$1» es una columna generada: su definición no se puede modificar aquí",
  "The generated column \"$1\" uses the dropped column \"$2\"":
    "La columna generada «$1» usa la columna eliminada «$2»",
  "The primary key uses the dropped column \"$1\"":
    "La clave primaria usa la columna eliminada «$1»",
  "Column \"$1\" appears twice in the rebuilt table":
    "La columna «$1» aparece dos veces en la tabla reconstruida",
  "Couldn't find the relation $1 → $2 in the table's SQL":
    "No se ha encontrado la relación $1 → $2 en el SQL de la tabla",
  "Couldn't find the UNIQUE constraint of $1 in the table's SQL":
    "No se ha encontrado la restricción UNIQUE de $1 en el SQL de la tabla",
  "Unsupported foreign key action: $1":
    "Acción de clave foránea no admitida: $1",
  "Invalid default $1: $2":
    "Valor por defecto no válido $1: $2",
  "Foreign key violations: $1. Nothing was changed.":
    "Infracciones de clave foránea: $1. No se ha modificado nada.",
  "The view \"$1\" would break: $2. Nothing was changed.":
    "La vista «$1» dejaría de funcionar: $2. No se ha modificado nada.",
  "A CHECK of \"$1\" uses the dropped column \"$2\": it goes away with it":
    "Un CHECK de «$1» usa la columna eliminada «$2»: desaparece con ella",
  "The constraint $1 uses the dropped column \"$2\": it goes away with it":
    "La restricción $1 usa la columna eliminada «$2»: desaparece con ella",
  "Index \"$1\" uses the dropped column \"$2\": it won't be recreated":
    "El índice «$1» usa la columna eliminada «$2»: no se volverá a crear",
  "Trigger \"$1\" mentions the dropped column \"$2\": it won't be recreated":
    "El disparador «$1» menciona la columna eliminada «$2»: no se volverá a crear",
  // Test of a SQLite over SSH connection
  "SQLite $1 over SSH": "SQLite $1 vía SSH",
  "sqlite3 $1 over SSH": "sqlite3 $1 vía SSH",
  " doesn't exist yet: it will be created when you connect": " aún no existe: se creará al conectar",
  " · WAL mode (its -wal and -shm files sit next to it)": " · modo WAL (sus archivos -wal y -shm están a su lado)",
  " · read-only: the file isn't writable by $1": " · solo lectura: $1 no puede escribir en el archivo",
  " · read-only: its folder isn't writable by $1 (SQLite writes its journal / WAL files next to the database)": " · solo lectura: $1 no puede escribir en su carpeta (SQLite escribe sus archivos de diario / WAL junto a la base de datos)",
};
