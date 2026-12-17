/** SQL editor: query parameters, confirmation of dangerous statements, inspections, go to
 *  definition, live templates. */
export default {
  // Query parameters
  "Query parameters": "Parámetros de la consulta",
  "Send NULL instead of a value": "Enviar NULL en lugar de un valor",
  "Values are sent as text, never as SQL: the database converts them to the column's type.":
    "Los valores se envían como texto, nunca como SQL: la base de datos los convierte al tipo de la columna.",

  // Dangerous statements
  "Run this statement?": "¿Ejecutar esta instrucción?",
  "Run these {n} statements?": "¿Ejecutar estas {n} instrucciones?",
  "Run anyway": "Ejecutar de todos modos",
  "and {n} more": "y {n} más",
  "DELETE without WHERE: every row of the table is deleted": "DELETE sin WHERE: se eliminan todas las filas de la tabla",
  "UPDATE without WHERE: every row of the table is changed": "UPDATE sin WHERE: se modifican todas las filas de la tabla",
  "TRUNCATE: every row of the table is deleted": "TRUNCATE: se eliminan todas las filas de la tabla",
  "DROP: the object and its data are deleted": "DROP: se eliminan el objeto y sus datos",
  "Don't ask again (command palette to turn it back on)": "No volver a preguntar (se reactiva desde la paleta de comandos)",
  "Don't ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "No preguntar antes de DELETE / UPDATE sin WHERE, TRUNCATE y DROP",
  "Ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "Preguntar antes de DELETE / UPDATE sin WHERE, TRUNCATE y DROP",

  // Inspections
  "Unknown table {name}": "Tabla desconocida {name}",
  "Unknown column {name}": "Columna desconocida {name}",
  "Unknown column {name} in {table}": "Columna desconocida {name} en {table}",

  // Live templates
  "Live template": "Plantilla dinámica",
  "Live templates": "Plantillas dinámicas",
  "Live templates…": "Plantillas dinámicas…",
  Yours: "Tuyas",
  "Built-in": "Integradas",
  "New template": "Nueva plantilla",
  "Replaced by one of yours": "Sustituida por una de las tuyas",
  Abbreviation: "Abreviatura",
  Description: "Descripción",
  Template: "Plantilla",
  "An abbreviation is one word: letters, digits and _": "Una abreviatura es una sola palabra: letras, dígitos y _",
  "Another template has this abbreviation": "Otra plantilla tiene esta abreviatura",
  "Type the abbreviation in a console and pick it in the completion list. Tab moves between the placeholders:":
    "Escribe la abreviatura en una consola y elígela en la lista de autocompletado. Tab pasa de un marcador a otro:",
  "(with a default),": "(con un valor por defecto),",
  "is where the cursor ends;": "es la posición final del cursor;",
  "writes a $.": "escribe un $.",
  "Copy to my templates": "Copiar a mis plantillas",
  "Count the rows of a table": "Contar las filas de una tabla",
  "Count rows by value": "Contar las filas por valor",
} satisfies Record<string, string>;
