/** SQL editor: query parameters, confirmation of dangerous statements, inspections, go to
 *  definition, live templates. */
export default {
  // Query parameters
  "Query parameters": "Parametri della query",
  "Send NULL instead of a value": "Invia NULL invece di un valore",
  "Values are sent as text, never as SQL: the database converts them to the column's type.":
    "I valori vengono inviati come testo, mai come SQL: il database li converte nel tipo della colonna.",

  // Dangerous statements
  "Run this statement?": "Eseguire questa istruzione?",
  "Run these {n} statements?": "Eseguire queste {n} istruzioni?",
  "Run anyway": "Esegui comunque",
  "and {n} more": "e altre {n}",
  "DELETE without WHERE: every row of the table is deleted": "DELETE senza WHERE: tutte le righe della tabella vengono eliminate",
  "UPDATE without WHERE: every row of the table is changed": "UPDATE senza WHERE: tutte le righe della tabella vengono modificate",
  "TRUNCATE: every row of the table is deleted": "TRUNCATE: tutte le righe della tabella vengono eliminate",
  "DROP: the object and its data are deleted": "DROP: l'oggetto e i suoi dati vengono eliminati",
  "Don't ask again (command palette to turn it back on)": "Non chiedere più (riattivabile dalla palette dei comandi)",
  "Don't ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "Non chiedere prima di DELETE / UPDATE senza WHERE, TRUNCATE e DROP",
  "Ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "Chiedi prima di DELETE / UPDATE senza WHERE, TRUNCATE e DROP",

  // Inspections
  "Unknown table {name}": "Tabella sconosciuta {name}",
  "Unknown column {name}": "Colonna sconosciuta {name}",
  "Unknown column {name} in {table}": "Colonna sconosciuta {name} in {table}",

  // Live templates
  "Live template": "Modello dinamico",
  "Live templates": "Modelli dinamici",
  "Live templates…": "Modelli dinamici…",
  Yours: "I tuoi",
  "Built-in": "Predefiniti",
  "New template": "Nuovo modello",
  "Replaced by one of yours": "Sostituito da uno dei tuoi",
  Abbreviation: "Abbreviazione",
  Description: "Descrizione",
  Template: "Modello",
  "An abbreviation is one word: letters, digits and _": "Un'abbreviazione è una sola parola: lettere, cifre e _",
  "Another template has this abbreviation": "Un altro modello ha questa abbreviazione",
  "Type the abbreviation in a console and pick it in the completion list. Tab moves between the placeholders:":
    "Digita l'abbreviazione in una console e sceglila nell'elenco di completamento. Tab passa da un segnaposto all'altro:",
  "(with a default),": "(con un valore predefinito),",
  "is where the cursor ends;": "è la posizione finale del cursore;",
  "writes a $.": "scrive un $.",
  "Copy to my templates": "Copia nei miei modelli",
  "Count the rows of a table": "Conta le righe di una tabella",
  "Count rows by value": "Conta le righe per valore",
} satisfies Record<string, string>;
