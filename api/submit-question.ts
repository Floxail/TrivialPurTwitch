import type { VercelRequest, VercelResponse } from '@vercel/node';
import { checkRateLimit, applyCors, validateSubmission } from './_utils.js';
import { requireUser } from './_auth.js';
import { getDb, runMigrations } from './_db.js';


export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    await runMigrations();
  } catch {
    // Ignore migration errors, continue
  }

  // 100/min : la soumission en masse (contribution-page) envoie une requête par question
  if (checkRateLimit(req, res, 100, 60_000)) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    // Twitch, Discord ou Google (lit account_links, donc dans le try)
    const user = await requireUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Connexion requise' });
    }

    const validation = validateSubmission(req.body);
    if ('error' in validation) {
      return res.status(400).json({ error: validation.error });
    }
    const s = validation.submission;

    // Générer un ID unique
    const id = `sub_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;

    // Un seul ping Discord par vague : rien si une soumission pending a moins de 10 min
    // ponytail: check non atomique, requêtes bulk parallèles peuvent donner 2-3 pings
    const webhook = process.env.DISCORD_QUESTION_SUBMIT_WEBHOOK;
    const recent = webhook
      ? await getDb().execute(
          `SELECT 1 FROM pending_questions WHERE status = 'pending' AND created_at > datetime('now', '-10 minutes') LIMIT 1`
        )
      : null;

    await getDb().execute({
      sql: `INSERT INTO pending_questions
            (id, question, answer, alternative_answers, category, box_name,
             question_type, qcm_options, qcm_correct_index, qcm_correct_indexes,
             image_url, answer_image_url, submitted_by, submitted_by_id, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now'))`,
      args: [
        id,
        s.question,
        s.answer,
        s.alternativeAnswers ? JSON.stringify(s.alternativeAnswers) : null,
        s.category,
        s.boxName,
        s.questionType,
        s.qcmOptions ? JSON.stringify(s.qcmOptions) : null,
        s.qcmCorrectIndex,
        s.qcmCorrectIndexes ? JSON.stringify(s.qcmCorrectIndexes) : null,
        s.imageUrl,
        s.answerImageUrl,
        user.login,
        user.userId,
      ],
    });

    if (webhook && recent && recent.rows.length === 0) {
      // Awaité : Vercel peut geler la fonction après la réponse. Échec = juste loggé.
      const pingId = process.env.DISCORD_QUESTION_SUBMIT_PING_USER_ID;
      try {
        await fetch(webhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            content: `${pingId ? `<@${pingId}> ` : ''}📝 Nouvelle(s) question(s) soumise(s) par **${user.login}** — https://trivial.floxail.fr/system-mod-portal`,
            // Seul pingId peut être pingé : le pseudo utilisateur ne doit pas pouvoir pinger @everyone
            allowed_mentions: { parse: [], users: pingId ? [pingId] : [] },
          }),
        });
      } catch (err) {
        console.error('Discord webhook error:', err);
      }
    }

    return res.status(201).json({
      success: true,
      id,
      message: 'Question soumise pour modération',
    });
  } catch (err) {
    console.error('Submit question error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
