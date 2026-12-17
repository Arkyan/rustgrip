/** Console transactions: Auto / Manual mode, Commit, Rollback, their state and guards. */
export default {
  // Toolbar
  Transaction: "Transaction",
  "Transaction mode": "Mode de transaction",
  Manual: "Manuel",
  "Auto: each statement is committed. Manual: statements run in a transaction until Commit or Rollback. Right-click: the mode of new consoles":
    "Auto : chaque instruction est validée. Manuel : les instructions s'exécutent dans une transaction jusqu'à Valider ou Annuler. Clic droit : le mode des nouvelles consoles",
  Commit: "Valider",
  Rollback: "Annuler",
  "Commit the transaction ({shortcut})": "Valider la transaction ({shortcut})",
  "Roll back the transaction ({shortcut})": "Annuler la transaction ({shortcut})",
  "The transaction failed: it can only be rolled back": "La transaction a échoué : elle ne peut qu'être annulée",
  "New consoles: Auto": "Nouvelles consoles : Auto",
  "New consoles: Manual": "Nouvelles consoles : Manuel",

  // Status bar, tab
  "Transaction open": "Transaction ouverte",
  "Transaction failed: roll back": "Transaction en échec : annulez-la",
  "Not committed until Commit": "Rien n'est validé avant Valider",
  "Transaction committed": "Transaction validée",
  "Transaction rolled back": "Transaction annulée",

  // Before closing, disconnecting, quitting, Auto mode
  "Open transaction on {name}": "Transaction ouverte sur {name}",
  "The transaction failed (an error aborted it): it can only be rolled back.":
    "La transaction a échoué (une erreur l'a interrompue) : elle ne peut qu'être annulée.",
  "{n} statement ran in a transaction that isn't committed.": "{n} instruction a été exécutée dans une transaction non validée.",
  "{n} statements ran in a transaction that isn't committed.": "{n} instructions ont été exécutées dans une transaction non validée.",
  "A transaction is open and not committed.": "Une transaction est ouverte et n'est pas validée.",
  "Closing the console ends the transaction.": "Fermer la console met fin à la transaction.",
  "Disconnecting ends the transaction.": "Se déconnecter met fin à la transaction.",
  "Quitting ends the transaction.": "Quitter met fin à la transaction.",
  "Auto mode commits each statement: end this transaction first.": "Le mode Auto valide chaque instruction : terminez d'abord cette transaction.",
  "Couldn't end the transaction on {name}": "Impossible de terminer la transaction sur {name}",
  "The connection may be lost. What wasn't committed is lost with the session.":
    "La connexion est peut-être perdue. Ce qui n'a pas été validé est perdu avec la session.",
  "Quit anyway": "Quitter quand même",
  "Disconnect anyway": "Se déconnecter quand même",
  "Still connected with the previous settings: they apply once disconnected":
    "Toujours connecté avec les anciens paramètres : les nouveaux s'appliquent après la déconnexion",

  // Command palette
  "Commit the console's transaction": "Valider la transaction de la console",
  "Roll back the console's transaction": "Annuler la transaction de la console",
  "Switch the console between Auto and Manual transactions": "Basculer la console entre transactions Auto et Manuelles",
};
