/**
 * Vercel Serverless: GET /api/state
 *
 * Returns the latest bot state from Supabase.
 */
const supabase = require('../lib/supabase');

const { checkServerlessAuth } = require('../lib/dashboard-auth');

module.exports = async (req, res) => {
  if (!checkServerlessAuth(req, res)) return;

  supabase.initialize();

  const state = await supabase.loadState();
  if (state) {
    res.json(state);
  } else {
    res.json({ error: 'No state available', hint: 'Bot may not be running yet' });
  }
};
