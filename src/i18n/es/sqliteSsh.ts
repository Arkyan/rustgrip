/** SQLite over SSH: a database file on a server, opened with its sqlite3 (connection dialog). */
export default {
  "Where the database file is": "Ubicación del archivo de base de datos",
  "Local file": "Archivo local",
  "On a server, over SSH": "En un servidor, vía SSH",
  "Database file on the server": "Archivo de base de datos en el servidor",
  "(absolute, or relative to the SSH user's home)": "(absoluta, o relativa a la carpeta personal del usuario SSH)",
  "sqlite3 binary": "Binario sqlite3",
  "The server's sqlite3 command-line tool (3.28 or later) runs the queries: the file is never copied.":
    "La herramienta de línea de comandos sqlite3 del servidor (3.28 o posterior) ejecuta las consultas: el archivo nunca se copia.",
  "Create the database file if it doesn't exist": "Crear el archivo de base de datos si no existe",
  "Queries run in the server's sqlite3 (sudo apt install sqlite3 if it's missing). Writing needs write access to the file and to its folder (journal, -wal and -shm files sit next to the database). Other programs can keep using the database: a locked database is waited for up to 5 s.":
    "Las consultas se ejecutan en el sqlite3 del servidor (sudo apt install sqlite3 si falta). Para escribir se necesita permiso de escritura en el archivo y en su carpeta (los archivos de diario, -wal y -shm están junto a la base de datos). Otros programas pueden seguir usando la base de datos: si está bloqueada, se espera hasta 5 s.",
  "SSH server": "Servidor SSH",
};
