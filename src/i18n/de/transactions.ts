/** Console transactions: Auto / Manual mode, Commit, Rollback, their state and guards. */
export default {
  // Toolbar
  Transaction: "Transaktion",
  "Transaction mode": "Transaktionsmodus",
  Manual: "Manuell",
  "Auto: each statement is committed. Manual: statements run in a transaction until Commit or Rollback. Right-click: the mode of new consoles":
    "Auto: Jede Anweisung wird festgeschrieben. Manuell: Anweisungen laufen in einer Transaktion bis Commit oder Rollback. Rechtsklick: der Modus neuer Konsolen",
  Commit: "Commit",
  Rollback: "Rollback",
  "Commit the transaction ({shortcut})": "Transaktion festschreiben ({shortcut})",
  "Roll back the transaction ({shortcut})": "Transaktion zurücksetzen ({shortcut})",
  "The transaction failed: it can only be rolled back": "Die Transaktion ist fehlgeschlagen: Sie kann nur zurückgesetzt werden",
  "New consoles: Auto": "Neue Konsolen: Auto",
  "New consoles: Manual": "Neue Konsolen: Manuell",

  // Status bar, tab
  "Transaction open": "Transaktion offen",
  "Transaction failed: roll back": "Transaktion fehlgeschlagen: zurücksetzen",
  "Not committed until Commit": "Erst mit Commit festgeschrieben",
  "Transaction committed": "Transaktion festgeschrieben",
  "Transaction rolled back": "Transaktion zurückgesetzt",

  // Before closing, disconnecting, quitting, Auto mode
  "Open transaction on {name}": "Offene Transaktion auf {name}",
  "The transaction failed (an error aborted it): it can only be rolled back.":
    "Die Transaktion ist fehlgeschlagen (ein Fehler hat sie abgebrochen): Sie kann nur zurückgesetzt werden.",
  "{n} statement ran in a transaction that isn't committed.": "{n} Anweisung lief in einer nicht festgeschriebenen Transaktion.",
  "{n} statements ran in a transaction that isn't committed.": "{n} Anweisungen liefen in einer nicht festgeschriebenen Transaktion.",
  "A transaction is open and not committed.": "Eine Transaktion ist offen und nicht festgeschrieben.",
  "Closing the console ends the transaction.": "Das Schließen der Konsole beendet die Transaktion.",
  "Disconnecting ends the transaction.": "Das Trennen der Verbindung beendet die Transaktion.",
  "Quitting ends the transaction.": "Das Beenden von RustGrip beendet die Transaktion.",
  "Auto mode commits each statement: end this transaction first.": "Der Auto-Modus schreibt jede Anweisung fest: Beenden Sie zuerst diese Transaktion.",
  "Couldn't end the transaction on {name}": "Die Transaktion auf {name} konnte nicht beendet werden",
  "The connection may be lost. What wasn't committed is lost with the session.":
    "Die Verbindung ist möglicherweise verloren. Was nicht festgeschrieben wurde, geht mit der Sitzung verloren.",
  "Quit anyway": "Trotzdem beenden",
  "Disconnect anyway": "Trotzdem trennen",
  "Still connected with the previous settings: they apply once disconnected":
    "Noch mit den bisherigen Einstellungen verbunden: Die neuen gelten nach dem Trennen",

  // Command palette
  "Commit the console's transaction": "Transaktion der Konsole festschreiben",
  "Roll back the console's transaction": "Transaktion der Konsole zurücksetzen",
  "Switch the console between Auto and Manual transactions": "Konsole zwischen automatischen und manuellen Transaktionen umschalten",
};
