// Paquet vide (voir package.json) : seul l'installeur NSIS est construit. app-builder-lib ne
// charge ce module que pour la cible Squirrel.Windows ; s'il l'est, échouer clairement.
throw new Error('Cible Squirrel.Windows non prise en charge : electron-builder-squirrel-windows est remplacé par un paquet vide (stubs/).');
