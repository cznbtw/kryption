// ecosystem.config.js — PM2 process manager config.
// Start with:  pm2 start ecosystem.config.js
// PM2 restarts the app if it crashes and (after "pm2 startup" + "pm2 save") after a reboot.

module.exports = {
  apps: [
    {
      name: 'rare-answer',
      script: 'server.js',
      // One instance only: SQLite file + in-memory rate limit live in one process.
      instances: 1,
      exec_mode: 'fork',
      max_memory_restart: '200M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        GAME_TZ: 'Asia/Seoul',
        // DB_PATH: '/home/ubuntu/rare-answer/data/game.db', // optional, default is data/game.db
      },
    },
  ],
};
