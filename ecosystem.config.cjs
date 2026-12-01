module.exports = {
  apps: [
    {
      name: 'isp-api',
      cwd: '/opt/isp/isp-billing',
      script: '/opt/isp/isp-billing/apps/api/dist/main.js',
      interpreter: '/usr/bin/node',
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
        PORT: '3001',
      },
      max_memory_restart: '1G',
      time: true,
    },
    {
      name: 'isp-web',
      cwd: '/opt/isp/isp-billing',
      script: '/usr/bin/npm',
      args: ['run', 'start', '-w', '@isp/web'],
      interpreter: '/usr/bin/node',
      exec_mode: 'fork',
      env: {
        NODE_ENV: 'production',
      },
      max_memory_restart: '1G',
      time: true,
    },
  ],
};
