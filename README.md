# orapa-push

Serveur des notifications des jeux, et petit stockage de blocs chiffrés. Il tourne chez Cloudflare (Workers), publié automatiquement à chaque dépôt sur ce dépôt GitHub.

## Mettre à jour
« Add file », « Upload files », déposer `worker.js`, puis « Commit changes ». Cloudflare publie en une minute environ. `wrangler.toml` ne change pas.

Vérifier : ouvrir https://orapa-push.simon-bignon.workers.dev/ ; la réponse doit contenir `"tableau":true`.

## Ce qu'il fait
- Envoi des notifications (coup joué, message, invitation, relance) et rappel de 20 h.
- Duel du jour d'Orapa : 8 jours.
- Changement de téléphone : 24 heures.
- Sauvegarde automatique : la dernière copie et celle d'un jour précédent, 180 jours.
- Classement de la semaine du Skyjo : 21 jours.
- Tableau du jour d'Orapa : 3 jours.

Les contenus arrivent déjà chiffrés par les téléphones, sous un identifiant tiré de leur code, et le serveur ne peut pas les lire. Une exception : le tableau du jour (noms et résultats), en clair puisque tous les joueurs le voient. Le serveur n'accepte que les demandes venant de https://simsim-1705.github.io.

## Réglages dans Cloudflare
- Secret `VAPID_KEY` : la clé privée des notifications. Elle ne doit jamais être déposée ici.
- Stockage KV lié sous le nom `KV` (dans `wrangler.toml`).
