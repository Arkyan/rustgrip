/** Structure editor, relation dialog, table operations (drop / empty / rename / create), confirm dialogs, DDL problems. */
export default {
  // ---- Dialogs ----
  OK: "OK",
  "Type {text} to confirm": "Digita {text} per confermare",

  // ---- StructureEditor ----
  "Drop column {names}? Their data will be permanently deleted.": "Eliminare la colonna {names}? I suoi dati verranno eliminati definitivamente.",
  "Drop columns {names}? Their data will be permanently deleted.": "Eliminare le colonne {names}? I loro dati verranno eliminati definitivamente.",
  "Structure updated ({n} statement)": "Struttura aggiornata ({n} istruzione)",
  "Structure updated ({n} statements)": "Struttura aggiornata ({n} istruzioni)",
  "Loading structure…": "Caricamento della struttura…",
  "Add column": "Aggiungi colonna",
  "(SQL expression)": "(espressione SQL)",
  Relation: "Relazione",
  column_name: "nome_colonna",
  none: "nessuno",
  "{name} · on delete {action}": "{name} · all'eliminazione: {action}",
  "Add a relation from this column": "Aggiungi una relazione da questa colonna",
  link: "collega",
  "Keep column": "Mantieni la colonna",
  "Drop column": "Elimina colonna",
  Relations: "Relazioni",
  "Add relation": "Aggiungi relazione",
  "No foreign keys. Use “Add relation” or the link button on a column.":
    "Nessuna chiave esterna. Usa «Aggiungi relazione» o il pulsante «collega» di una colonna.",
  Keep: "Mantieni",
  "Drop relation": "Elimina relazione",
  "Referenced by": "Referenziata da",
  Indexes: "Indici",
  "Add index": "Aggiungi indice",
  "Drop index": "Elimina indice",
  "Columns (in order):": "Colonne (in ordine):",
  Unique: "Univoco",
  "index name": "nome dell'indice",
  "SQL to run ({n})": "SQL da eseguire ({n})",
  "No changes": "Nessuna modifica",
  Reset: "Reimposta",
  "MySQL commits each structure change immediately: if one fails, the ones before it stay applied.":
    "MySQL esegue il commit di ogni modifica della struttura subito: se una non riesce, quelle precedenti restano applicate.",

  // ---- RelationDialog ----
  "Types differ ({local} vs {target}): the database may refuse the relation.":
    "I tipi sono diversi ({local} / {target}): il database potrebbe rifiutare la relazione.",
  'SET NULL needs "{name}" to accept NULL.': "SET NULL richiede che «{name}» accetti NULL.",
  'A column named "{name}" already exists.': "Esiste già una colonna di nome «{name}».",
  "{column} isn't a primary key: it must at least have a UNIQUE index.":
    "{column} non è una chiave primaria: deve avere almeno un indice UNIQUE.",
  "New relation": "Nuova relazione",
  "(this table)": "(questa tabella)",
  "Existing column": "Colonna esistente",
  "New column": "Nuova colonna",
  Nullable: "Ammette NULL",
  " · type {type}": " · tipo {type}",
  References: "Fa riferimento a",
  "— table —": "— tabella —",
  "On delete": "All'eliminazione",
  "On update": "All'aggiornamento",
  "Constraint name": "Nome del vincolo",
  "CASCADE deletes / updates the rows of {table} along with the referenced row; SET NULL empties the column; RESTRICT / NO ACTION refuse the change.":
    "CASCADE elimina / aggiorna le righe di {table} insieme alla riga referenziata; SET NULL svuota la colonna; RESTRICT / NO ACTION rifiutano la modifica.",

  // ---- TableOps ----
  "Drop table {table}?": "Eliminare la tabella {table}?",
  "The table {table} and all its rows will be {deleted}. Tables referencing it may block the drop.":
    "La tabella {table} e tutte le sue righe verranno {deleted}. Le tabelle che la referenziano possono bloccarne l'eliminazione.",
  "permanently deleted": "eliminate definitivamente",
  "Drop table": "Elimina tabella",
  "Dropped {table}": "{table} eliminata",
  "Empty {table}?": "Svuotare {table}?",
  "Every row of {table} will be deleted; the structure stays.": "Tutte le righe di {table} verranno eliminate; la struttura resta.",
  "Delete all rows": "Elimina tutte le righe",
  "{table} emptied": "{table} svuotata",
  "Rename {table}": "Rinomina {table}",
  "New name": "Nuovo nome",
  "Renamed to {name}": "Rinominata in {name}",
  "Created {table}": "{table} creata",
  "New table": "Nuova tabella",
  "in {namespace}": "in {namespace}",
  table_name: "nome_tabella",
  "Auto-increment": "Incremento automatico",
  Auto: "Auto",
  column: "colonna",
  "Relations and indexes can be added afterwards in the Structure tab.":
    "Relazioni e indici possono essere aggiunti in seguito nella scheda Struttura.",
  "PK = primary key": "PK = chiave primaria",
  "Create table": "Crea tabella",

  // ---- ddl.ts problems ----
  "SQLite can't drop the relation {columns} → {table} without rebuilding the table.":
    "SQLite non può eliminare la relazione {columns} → {table} senza ricostruire la tabella.",
  "The primary key index can't be dropped from here.": "L'indice della chiave primaria non può essere eliminato da qui.",
  "{name} belongs to a UNIQUE constraint; SQLite can't drop it without rebuilding the table.":
    "{name} appartiene a un vincolo UNIQUE; SQLite non può eliminarlo senza ricostruire la tabella.",
  "SQLite can't add a relation to the existing column {columns}: create it on a new column instead.":
    "SQLite non può aggiungere una relazione sulla colonna esistente {columns}: creala invece su una nuova colonna.",
  "MySQL / MariaDB (InnoDB) don't support SET DEFAULT on relations.": "MySQL / MariaDB (InnoDB) non supportano SET DEFAULT sulle relazioni.",
  'ON ... SET NULL needs "{name}" to accept NULL (uncheck Not null).': "ON ... SET NULL richiede che «{name}» accetti NULL (deseleziona Non nullo).",
  "Give the table a name.": "Dai un nome alla tabella.",
  "Add at least one column.": "Aggiungi almeno una colonna.",
  'Column "{name}" appears twice.': "La colonna «{name}» compare due volte.",
  "Only one column can auto-increment.": "Solo una colonna può avere l'incremento automatico.",
  'The auto-increment column "{name}" must be the primary key.': "La colonna con incremento automatico «{name}» deve essere la chiave primaria.",
  "SQLite can't auto-increment a composite primary key.": "SQLite non può applicare l'incremento automatico a una chiave primaria composta.",
} satisfies Record<string, string>;
