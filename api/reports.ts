import type { VercelRequest, VercelResponse } from '@vercel/node';
import { requireAdminAuth, checkRateLimit, applyCors, LIMITS } from './_utils.js';
import { requireUser } from './_auth.js';
import { getDb, runMigrations } from './_db.js';

const REPORT_COMMENT_MAX = 200;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    return await handleReports(req, res);
  } catch (err) {
    console.error('Reports API error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function handleReports(req: VercelRequest, res: VercelResponse) {
  await runMigrations();
  const database = getDb();

  // POST — Créer un signalement (tout utilisateur connecté)
  if (req.method === 'POST') {
    if (checkRateLimit(req, res, 5, 60_000)) return;

    const user = await requireUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Connexion requise' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { questionId, questionText, reason } = body;
    const comment = String(body.comment ?? '').trim();

    if (!questionId || !questionText || !reason) {
      return res.status(400).json({ error: 'questionId, questionText et reason sont requis' });
    }
    if (typeof questionId !== 'string' || questionId.length > LIMITS.id
      || typeof questionText !== 'string' || questionText.length > LIMITS.question) {
      return res.status(400).json({ error: 'questionId ou questionText invalide' });
    }

    const validReasons = [
      'reponse_non_accepter',
      'categorie_incorrecte',
      'question_obsolete',
      'autre',
    ];
    if (!validReasons.includes(reason)) {
      return res.status(400).json({ error: 'Raison invalide' });
    }
    if (comment.length > REPORT_COMMENT_MAX || (reason === 'autre' && !comment)) {
      return res.status(400).json({ error: `Précision requise pour "Autre" (max ${REPORT_COMMENT_MAX} caractères)` });
    }

    const id = `report_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    await database.execute({
      sql: `INSERT INTO question_reports (id, question_id, question_text, reason, comment, reported_by, reported_by_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [id, questionId, questionText, reason, comment || null, user.login, user.userId],
    });

    return res.status(201).json({ success: true, id });
  }

  // GET — Lister les signalements (admin uniquement)
  if (req.method === 'GET') {
    const admin = await requireAdminAuth(req);
    if (!admin) return res.status(401).json({ error: 'Unauthorized' });

    const status = (req.query.status as string) || 'pending';

    const result = await database.execute({
      sql: `SELECT * FROM question_reports WHERE status = ? ORDER BY created_at DESC`,
      args: [status],
    });

    const reports = result.rows.map(row => ({
      id: row.id,
      questionId: row.question_id,
      questionText: row.question_text,
      reason: row.reason,
      comment: row.comment,
      reportedBy: row.reported_by,
      reportedById: row.reported_by_id,
      status: row.status,
      createdAt: row.created_at,
      resolvedAt: row.resolved_at,
    }));

    return res.status(200).json(reports);
  }

  // PUT — Marquer comme traité (admin uniquement)
  if (req.method === 'PUT') {
    const admin = await requireAdminAuth(req);
    if (!admin) return res.status(401).json({ error: 'Unauthorized' });

    const putBody = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { reportId } = putBody;
    if (!reportId) return res.status(400).json({ error: 'reportId requis' });

    await database.execute({
      sql: `UPDATE question_reports SET status = 'resolved', resolved_at = datetime('now') WHERE id = ?`,
      args: [reportId],
    });

    return res.status(200).json({ success: true });
  }

  // DELETE — Supprimer un signalement (admin uniquement)
  if (req.method === 'DELETE') {
    const admin = await requireAdminAuth(req);
    if (!admin) return res.status(401).json({ error: 'Unauthorized' });

    const delBody = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { reportId: delReportId } = delBody;
    if (!delReportId) return res.status(400).json({ error: 'reportId requis' });

    await database.execute({
      sql: `DELETE FROM question_reports WHERE id = ?`,
      args: [delReportId],
    });

    return res.status(200).json({ success: true });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
