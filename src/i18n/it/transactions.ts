/** Console transactions: Auto / Manual mode, Commit, Rollback, their state and guards. */
export default {
  // Toolbar
  Transaction: "Transazione",
  "Transaction mode": "Modalità di transazione",
  Manual: "Manuale",
  "Auto: each statement is committed. Manual: statements run in a transaction until Commit or Rollback. Right-click: the mode of new consoles":
    "Auto: ogni istruzione viene confermata. Manuale: le istruzioni vengono eseguite in una transazione fino a Conferma o Annulla. Clic destro: la modalità delle nuove console",
  Commit: "Conferma",
  Rollback: "Annulla",
  "Commit the transaction ({shortcut})": "Conferma la transazione ({shortcut})",
  "Roll back the transaction ({shortcut})": "Annulla la transazione ({shortcut})",
  "The transaction failed: it can only be rolled back": "La transazione è fallita: può solo essere annullata",
  "New consoles: Auto": "Nuove console: Auto",
  "New consoles: Manual": "Nuove console: Manuale",

  // Status bar, tab
  "Transaction open": "Transazione aperta",
  "Transaction failed: roll back": "Transazione fallita: annullala",
  "Not committed until Commit": "Nulla è confermato prima di Conferma",
  "Transaction committed": "Transazione confermata",
  "Transaction rolled back": "Transazione annullata",

  // Before closing, disconnecting, quitting, Auto mode
  "Open transaction on {name}": "Transazione aperta su {name}",
  "The transaction failed (an error aborted it): it can only be rolled back.":
    "La transazione è fallita (un errore l'ha interrotta): può solo essere annullata.",
  "{n} statement ran in a transaction that isn't committed.": "{n} istruzione è stata eseguita in una transazione non confermata.",
  "{n} statements ran in a transaction that isn't committed.": "{n} istruzioni sono state eseguite in una transazione non confermata.",
  "A transaction is open and not committed.": "Una transazione è aperta e non confermata.",
  "Closing the console ends the transaction.": "Chiudere la console termina la transazione.",
  "Disconnecting ends the transaction.": "Disconnettersi termina la transazione.",
  "Quitting ends the transaction.": "Uscire termina la transazione.",
  "Auto mode commits each statement: end this transaction first.": "La modalità Auto conferma ogni istruzione: termina prima questa transazione.",
  "Couldn't end the transaction on {name}": "Impossibile terminare la transazione su {name}",
  "The connection may be lost. What wasn't committed is lost with the session.":
    "La connessione potrebbe essere persa. Ciò che non è stato confermato si perde con la sessione.",
  "Quit anyway": "Esci comunque",
  "Disconnect anyway": "Disconnetti comunque",
  "Still connected with the previous settings: they apply once disconnected":
    "Ancora connesso con le impostazioni precedenti: le nuove si applicano dopo la disconnessione",

  // Command palette
  "Commit the console's transaction": "Conferma la transazione della console",
  "Roll back the console's transaction": "Annulla la transazione della console",
  "Switch the console between Auto and Manual transactions": "Passa la console tra transazioni Auto e Manuali",
};
