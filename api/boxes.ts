import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireAdminAuth, applyCors, checkRateLimit, optionalString, LIMITS } from './_utils.js';
import { requireUser } from './_auth.js';
import { getDb, runMigrations } from './_db.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCors(res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    await runMigrations();

    // ==================== GET ====================
    if (req.method === 'GET') {
      const result = await getDb().execute('SELECT name, card_numbers, ordered, created_by, description, hidden, parent_box FROM boxes ORDER BY name');

      const boxes = result.rows.map((row) => ({
        name: row.name,
        cardNumbers: row.card_numbers ? JSON.parse(row.card_numbers as string) : [],
        ordered: row.ordered === 1,
        createdBy: row.created_by || null,
        description: row.description || null,
        hidden: row.hidden === 1,
        parentBox: row.parent_box || null,
      }));

      return res.status(200).json({ boxes });
    }

    // ==================== POST (créer une boîte — tout utilisateur connecté) ====================
    if (req.method === 'POST') {
      if (checkRateLimit(req, res, 10, 60_000)) return;

      const user = await requireUser(req);
      if (!user) {
        return res.status(401).json({ error: 'Connexion requise' });
      }

      const { name, ordered, description, parentBox } = req.body;

      if (!name || typeof name !== 'string' || name.trim().length === 0) {
        return res.status(400).json({ error: 'Le nom de la boîte est requis' });
      }
      if (name.trim().length > LIMITS.boxName) {
        return res.status(400).json({ error: `Nom de boîte limité à ${LIMITS.boxName} caractères` });
      }
      const desc = optionalString(description, LIMITS.description);
      const parent = optionalString(parentBox, LIMITS.boxName);
      if (desc === false || parent === false) {
        return res.status(400).json({ error: 'description ou parentBox invalide' });
      }

      await getDb().execute({
        sql: 'INSERT OR IGNORE INTO boxes (name, card_numbers, ordered, created_by, created_by_id, description, parent_box) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [name.trim(), '[]', ordered ? 1 : 0, user.login, user.userId, desc, parent],
      });

      return res.status(201).json({ success: true, name: name.trim() });
    }

    // ==================== AUTH ADMIN REQUISE (PATCH, PUT, DELETE) ====================
    const admin = await requireAdminAuth(req);
    if (!admin) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    // ==================== PATCH (mettre à jour ordered / description) ====================
    if (req.method === 'PATCH') {
      const { name, ordered, description } = req.body;

      if (!name || typeof name !== 'string' || name.trim().length === 0) {
        return res.status(400).json({ error: 'Le nom de la boîte est requis' });
      }

      const setClauses: string[] = [];
      const args: any[] = [];

      if (ordered !== undefined) {
        setClauses.push('ordered = ?');
        args.push(ordered ? 1 : 0);
      }
      if (description !== undefined) {
        setClauses.push('description = ?');
        args.push(description || null);
      }
      if (req.body.hidden !== undefined) {
        setClauses.push('hidden = ?');
        args.push(req.body.hidden ? 1 : 0);
      }
      if (req.body.created_by !== undefined) {
        setClauses.push('created_by = ?');
        args.push(req.body.created_by || null);
      }
      if (req.body.parentBox !== undefined) {
        setClauses.push('parent_box = ?');
        args.push(req.body.parentBox || null);
      }

      if (setClauses.length === 0) {
        return res.status(400).json({ error: 'Rien à mettre à jour' });
      }

      args.push(name.trim());

      // Garantir l'existence de la row boxes pour cette boîte
      // (les boîtes peuvent exister uniquement via la table questions si elles ont été importées en masse).
      // Sinon UPDATE ne touche aucune ligne et la modif est silencieusement perdue.
      await getDb().batch([
        {
          sql: 'INSERT OR IGNORE INTO boxes (name, card_numbers) VALUES (?, ?)',
          args: [name.trim(), '[]'],
        },
        {
          sql: `UPDATE boxes SET ${setClauses.join(', ')} WHERE name = ?`,
          args,
        },
      ]);

      return res.status(200).json({ success: true, name: name.trim() });
    }

    // ==================== PUT (renommer une boîte) ====================
    if (req.method === 'PUT') {
      const { oldName, newName } = req.body;

      if (!oldName || typeof oldName !== 'string' || oldName.trim().length === 0) {
        return res.status(400).json({ error: 'oldName est requis' });
      }
      if (!newName || typeof newName !== 'string' || newName.trim().length === 0) {
        return res.status(400).json({ error: 'newName est requis' });
      }
      if (oldName.trim() === newName.trim()) {
        return res.status(400).json({ error: 'Le nouveau nom est identique à l\'ancien' });
      }

      await getDb().batch([
        {
          sql: 'UPDATE boxes SET name = ? WHERE name = ?',
          args: [newName.trim(), oldName.trim()],
        },
        {
          sql: 'UPDATE questions SET box_name = ? WHERE box_name = ?',
          args: [newName.trim(), oldName.trim()],
        },
        {
          // Les sous-boîtes pointent vers le master par son nom
          sql: 'UPDATE boxes SET parent_box = ? WHERE parent_box = ?',
          args: [newName.trim(), oldName.trim()],
        },
      ]);

      return res.status(200).json({ success: true, oldName: oldName.trim(), newName: newName.trim() });
    }

    // ==================== DELETE (supprimer une boîte + ses questions) ====================
    if (req.method === 'DELETE') {
      const { name } = req.query;

      if (!name || typeof name !== 'string') {
        return res.status(400).json({ error: 'Le nom de la boîte est requis en query param' });
      }

      // Supprimer les questions de cette boîte puis la boîte elle-même
      await getDb().batch([
        {
          sql: 'DELETE FROM questions WHERE box_name = ?',
          args: [name],
        },
        {
          sql: 'DELETE FROM boxes WHERE name = ?',
          args: [name],
        },
      ]);

      return res.status(200).json({ success: true, name });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    console.error('API /boxes error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
