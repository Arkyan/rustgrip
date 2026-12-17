/** SQL editor: query parameters, confirmation of dangerous statements, inspections, go to
 *  definition, live templates. */
export default {
  // Query parameters
  "Query parameters": "Abfrageparameter",
  "Send NULL instead of a value": "NULL statt eines Werts senden",
  "Values are sent as text, never as SQL: the database converts them to the column's type.":
    "Die Werte werden als Text gesendet, nie als SQL: Die Datenbank wandelt sie in den Typ der Spalte um.",

  // Dangerous statements
  "Run this statement?": "Diese Anweisung ausführen?",
  "Run these {n} statements?": "Diese {n} Anweisungen ausführen?",
  "Run anyway": "Trotzdem ausführen",
  "and {n} more": "und {n} weitere",
  "DELETE without WHERE: every row of the table is deleted": "DELETE ohne WHERE: Alle Zeilen der Tabelle werden gelöscht",
  "UPDATE without WHERE: every row of the table is changed": "UPDATE ohne WHERE: Alle Zeilen der Tabelle werden geändert",
  "TRUNCATE: every row of the table is deleted": "TRUNCATE: Alle Zeilen der Tabelle werden gelöscht",
  "DROP: the object and its data are deleted": "DROP: Das Objekt und seine Daten werden gelöscht",
  "Don't ask again (command palette to turn it back on)": "Nicht mehr fragen (über die Befehlspalette wieder einschaltbar)",
  "Don't ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "Vor DELETE / UPDATE ohne WHERE, TRUNCATE und DROP nicht mehr fragen",
  "Ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "Vor DELETE / UPDATE ohne WHERE, TRUNCATE und DROP fragen",

  // Inspections
  "Unknown table {name}": "Unbekannte Tabelle {name}",
  "Unknown column {name}": "Unbekannte Spalte {name}",
  "Unknown column {name} in {table}": "Unbekannte Spalte {name} in {table}",

  // Live templates
  "Live template": "Live-Vorlage",
  "Live templates": "Live-Vorlagen",
  "Live templates…": "Live-Vorlagen…",
  Yours: "Eigene",
  "Built-in": "Integriert",
  "New template": "Neue Vorlage",
  "Replaced by one of yours": "Durch eine eigene ersetzt",
  Abbreviation: "Kürzel",
  Description: "Beschreibung",
  Template: "Vorlage",
  "An abbreviation is one word: letters, digits and _": "Ein Kürzel ist ein einziges Wort: Buchstaben, Ziffern und _",
  "Another template has this abbreviation": "Eine andere Vorlage hat dieses Kürzel",
  "Type the abbreviation in a console and pick it in the completion list. Tab moves between the placeholders:":
    "Tippen Sie das Kürzel in einer Konsole und wählen Sie es in der Vervollständigungsliste. Tab springt zwischen den Platzhaltern:",
  "(with a default),": "(mit Standardwert),",
  "is where the cursor ends;": "ist die Endposition des Cursors;",
  "writes a $.": "schreibt ein $.",
  "Copy to my templates": "In meine Vorlagen kopieren",
  "Count the rows of a table": "Zeilen einer Tabelle zählen",
  "Count rows by value": "Zeilen nach Wert zählen",
} satisfies Record<string, string>;
