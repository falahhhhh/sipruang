// Vercel Function: semua request /api/* diarahkan ke sini (lihat vercel.json)
const { handle } = require('../src/app');

module.exports = (req, res) => handle(req, res);
