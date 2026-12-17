/** Structure editor, relation dialog, table operations (drop / empty / rename / create), confirm dialogs, DDL problems. */
export default {
  // ---- Dialogs ----
  OK: "Aceptar",
  "Type {text} to confirm": "Escribe {text} para confirmar",

  // ---- StructureEditor ----
  "Drop column {names}? Their data will be permanently deleted.": "¿Eliminar la columna {names}? Sus datos se eliminarán definitivamente.",
  "Drop columns {names}? Their data will be permanently deleted.": "¿Eliminar las columnas {names}? Sus datos se eliminarán definitivamente.",
  "Structure updated ({n} statement)": "Estructura actualizada ({n} instrucción)",
  "Structure updated ({n} statements)": "Estructura actualizada ({n} instrucciones)",
  "Loading structure…": "Cargando la estructura…",
  "Add column": "Añadir columna",
  "(SQL expression)": "(expresión SQL)",
  Relation: "Relación",
  column_name: "nombre_columna",
  none: "ninguno",
  "{name} · on delete {action}": "{name} · al eliminar: {action}",
  "Add a relation from this column": "Añadir una relación desde esta columna",
  link: "relacionar",
  "Keep column": "Conservar la columna",
  "Drop column": "Eliminar la columna",
  Relations: "Relaciones",
  "Add relation": "Añadir relación",
  "No foreign keys. Use “Add relation” or the link button on a column.":
    "No hay claves foráneas. Usa «Añadir relación» o el botón «relacionar» de una columna.",
  Keep: "Conservar",
  "Drop relation": "Eliminar la relación",
  "Referenced by": "Referenciada por",
  Indexes: "Índices",
  "Add index": "Añadir índice",
  "Drop index": "Eliminar el índice",
  "Columns (in order):": "Columnas (en orden):",
  Unique: "Único",
  "index name": "nombre del índice",
  "SQL to run ({n})": "SQL que se ejecutará ({n})",
  "No changes": "Sin cambios",
  Reset: "Restablecer",
  "MySQL commits each structure change immediately: if one fails, the ones before it stay applied.":
    "MySQL confirma cada cambio de estructura de inmediato: si uno falla, los anteriores siguen aplicados.",

  // ---- RelationDialog ----
  "Types differ ({local} vs {target}): the database may refuse the relation.":
    "Los tipos son distintos ({local} y {target}): puede que la base de datos rechace la relación.",
  'SET NULL needs "{name}" to accept NULL.': "SET NULL requiere que «{name}» acepte NULL.",
  'A column named "{name}" already exists.': "Ya existe una columna llamada «{name}».",
  "{column} isn't a primary key: it must at least have a UNIQUE index.":
    "{column} no es una clave primaria: debe tener al menos un índice UNIQUE.",
  "New relation": "Nueva relación",
  "(this table)": "(esta tabla)",
  "Existing column": "Columna existente",
  "New column": "Columna nueva",
  Nullable: "Admite NULL",
  " · type {type}": " · tipo {type}",
  References: "Hace referencia a",
  "— table —": "— tabla —",
  "On delete": "Al eliminar",
  "On update": "Al actualizar",
  "Constraint name": "Nombre de la restricción",
  "CASCADE deletes / updates the rows of {table} along with the referenced row; SET NULL empties the column; RESTRICT / NO ACTION refuse the change.":
    "CASCADE elimina / actualiza las filas de {table} junto con la fila referenciada; SET NULL vacía la columna; RESTRICT / NO ACTION rechazan el cambio.",

  // ---- TableOps ----
  "Drop table {table}?": "¿Eliminar la tabla {table}?",
  "The table {table} and all its rows will be {deleted}. Tables referencing it may block the drop.":
    "La tabla {table} y todas sus filas se {deleted}. Las tablas que hacen referencia a ella pueden impedir la eliminación.",
  "permanently deleted": "eliminarán definitivamente",
  "Drop table": "Eliminar la tabla",
  "Dropped {table}": "{table} eliminada",
  "Empty {table}?": "¿Vaciar {table}?",
  "Every row of {table} will be deleted; the structure stays.": "Se eliminarán todas las filas de {table}; la estructura se conserva.",
  "Delete all rows": "Eliminar todas las filas",
  "{table} emptied": "{table} vaciada",
  "Rename {table}": "Cambiar nombre de {table}",
  "New name": "Nombre nuevo",
  "Renamed to {name}": "Nombre cambiado a {name}",
  "Created {table}": "{table} creada",
  "New table": "Nueva tabla",
  "in {namespace}": "en {namespace}",
  table_name: "nombre_tabla",
  "Auto-increment": "Autoincremento",
  Auto: "Auto",
  column: "columna",
  "Relations and indexes can be added afterwards in the Structure tab.":
    "Las relaciones y los índices se pueden añadir después en la pestaña Estructura.",
  "PK = primary key": "PK = clave primaria",
  "Create table": "Crear la tabla",

  // ---- ddl.ts problems ----
  "SQLite can't drop the relation {columns} → {table} without rebuilding the table.":
    "SQLite no puede eliminar la relación {columns} → {table} sin reconstruir la tabla.",
  "The primary key index can't be dropped from here.": "El índice de clave primaria no se puede eliminar desde aquí.",
  "{name} belongs to a UNIQUE constraint; SQLite can't drop it without rebuilding the table.":
    "{name} pertenece a una restricción UNIQUE; SQLite no puede eliminarlo sin reconstruir la tabla.",
  "SQLite can't add a relation to the existing column {columns}: create it on a new column instead.":
    "SQLite no puede añadir una relación a la columna existente {columns}: créala en una columna nueva.",
  "MySQL / MariaDB (InnoDB) don't support SET DEFAULT on relations.": "MySQL / MariaDB (InnoDB) no admiten SET DEFAULT en las relaciones.",
  'ON ... SET NULL needs "{name}" to accept NULL (uncheck Not null).': "ON ... SET NULL requiere que «{name}» acepte NULL (desmarca No nulo).",
  "Give the table a name.": "Ponle un nombre a la tabla.",
  "Add at least one column.": "Añade al menos una columna.",
  'Column "{name}" appears twice.': "La columna «{name}» aparece dos veces.",
  "Only one column can auto-increment.": "Solo una columna puede ser autoincremental.",
  'The auto-increment column "{name}" must be the primary key.': "La columna autoincremental «{name}» debe ser la clave primaria.",
  "SQLite can't auto-increment a composite primary key.": "SQLite no puede aplicar autoincremento a una clave primaria compuesta.",
} satisfies Record<string, string>;
