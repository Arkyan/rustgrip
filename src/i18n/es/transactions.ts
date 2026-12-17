/** Console transactions: Auto / Manual mode, Commit, Rollback, their state and guards. */
export default {
  // Toolbar
  Transaction: "Transacción",
  "Transaction mode": "Modo de transacción",
  Manual: "Manual",
  "Auto: each statement is committed. Manual: statements run in a transaction until Commit or Rollback. Right-click: the mode of new consoles":
    "Auto: cada instrucción se confirma. Manual: las instrucciones se ejecutan en una transacción hasta Confirmar o Revertir. Clic derecho: el modo de las consolas nuevas",
  Commit: "Confirmar",
  Rollback: "Revertir",
  "Commit the transaction ({shortcut})": "Confirmar la transacción ({shortcut})",
  "Roll back the transaction ({shortcut})": "Revertir la transacción ({shortcut})",
  "The transaction failed: it can only be rolled back": "La transacción ha fallado: solo se puede revertir",
  "New consoles: Auto": "Consolas nuevas: Auto",
  "New consoles: Manual": "Consolas nuevas: Manual",

  // Status bar, tab
  "Transaction open": "Transacción abierta",
  "Transaction failed: roll back": "Transacción fallida: reviértela",
  "Not committed until Commit": "Nada se confirma antes de Confirmar",
  "Transaction committed": "Transacción confirmada",
  "Transaction rolled back": "Transacción revertida",

  // Before closing, disconnecting, quitting, Auto mode
  "Open transaction on {name}": "Transacción abierta en {name}",
  "The transaction failed (an error aborted it): it can only be rolled back.":
    "La transacción ha fallado (un error la interrumpió): solo se puede revertir.",
  "{n} statement ran in a transaction that isn't committed.": "{n} instrucción se ejecutó en una transacción sin confirmar.",
  "{n} statements ran in a transaction that isn't committed.": "{n} instrucciones se ejecutaron en una transacción sin confirmar.",
  "A transaction is open and not committed.": "Hay una transacción abierta y sin confirmar.",
  "Closing the console ends the transaction.": "Cerrar la consola termina la transacción.",
  "Disconnecting ends the transaction.": "Desconectarse termina la transacción.",
  "Quitting ends the transaction.": "Salir termina la transacción.",
  "Auto mode commits each statement: end this transaction first.": "El modo Auto confirma cada instrucción: termina primero esta transacción.",
  "Couldn't end the transaction on {name}": "No se pudo terminar la transacción en {name}",
  "The connection may be lost. What wasn't committed is lost with the session.":
    "Puede que se haya perdido la conexión. Lo que no se confirmó se pierde con la sesión.",
  "Quit anyway": "Salir de todos modos",
  "Disconnect anyway": "Desconectar de todos modos",
  "Still connected with the previous settings: they apply once disconnected":
    "Sigues conectado con los ajustes anteriores: los nuevos se aplican tras desconectar",

  // Command palette
  "Commit the console's transaction": "Confirmar la transacción de la consola",
  "Roll back the console's transaction": "Revertir la transacción de la consola",
  "Switch the console between Auto and Manual transactions": "Cambiar la consola entre transacciones Auto y Manual",
};
