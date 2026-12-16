/** SQL editor: query parameters, confirmation of dangerous statements, inspections, go to
 *  definition, live templates. */
export default {
  // Query parameters
  "Query parameters": "Paramètres de la requête",
  "Send NULL instead of a value": "Envoyer NULL au lieu d'une valeur",
  "Values are sent as text and bound as parameters: the database converts them to the column's type.":
    "Les valeurs sont envoyées comme texte et liées comme paramètres : la base les convertit dans le type de la colonne.",

  // Dangerous statements
  "Run this statement?": "Exécuter cette instruction ?",
  "Run these {n} statements?": "Exécuter ces {n} instructions ?",
  "Run anyway": "Exécuter quand même",
  "and {n} more": "et {n} de plus",
  "DELETE without WHERE: every row of the table is deleted": "DELETE sans WHERE : toutes les lignes de la table sont supprimées",
  "UPDATE without WHERE: every row of the table is changed": "UPDATE sans WHERE : toutes les lignes de la table sont modifiées",
  "TRUNCATE: every row of the table is deleted": "TRUNCATE : toutes les lignes de la table sont supprimées",
  "DROP: the object and its data are deleted": "DROP : l'objet et ses données sont supprimés",
  "Don't ask again (command palette to turn it back on)": "Ne plus demander (réactivable depuis la palette de commandes)",
  "Don't ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "Ne plus demander avant DELETE / UPDATE sans WHERE, TRUNCATE et DROP",
  "Ask before DELETE / UPDATE without WHERE, TRUNCATE and DROP": "Demander avant DELETE / UPDATE sans WHERE, TRUNCATE et DROP",

  // Inspections
  "Unknown table {name}": "Table inconnue {name}",
  "Unknown column {name}": "Colonne inconnue {name}",
  "Unknown column {name} in {table}": "Colonne inconnue {name} dans {table}",

  // Live templates
  "Live template": "Modèle dynamique",
  "Live templates": "Modèles dynamiques",
  "Live templates…": "Modèles dynamiques…",
  Yours: "Les vôtres",
  "Built-in": "Intégrés",
  "New template": "Nouveau modèle",
  "Replaced by one of yours": "Remplacé par l'un des vôtres",
  Abbreviation: "Abréviation",
  Description: "Description",
  Template: "Modèle",
  "An abbreviation is one word: letters, digits and _": "Une abréviation est un seul mot : lettres, chiffres et _",
  "Another template has this abbreviation": "Un autre modèle a cette abréviation",
  "Type the abbreviation in a console and pick it in the completion list. Tab moves between the placeholders:":
    "Tapez l'abréviation dans une console et choisissez-la dans la liste de complétion. Tab passe d'un emplacement à l'autre :",
  "(with a default),": "(avec une valeur par défaut),",
  "is where the cursor ends;": "est la position finale du curseur ;",
  "writes a $.": "écrit un $.",
  "Copy to my templates": "Copier dans mes modèles",
  "Count the rows of a table": "Compter les lignes d'une table",
  "Count rows by value": "Compter les lignes par valeur",
} satisfies Record<string, string>;
