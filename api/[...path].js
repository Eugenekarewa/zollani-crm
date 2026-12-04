import { getDatabase } from '../src/db.js';
import { handleCrmRequest } from '../server.js';

export default async function handler(req, res) {
  const db = await getDatabase();
  await handleCrmRequest(db, req, res);
}
