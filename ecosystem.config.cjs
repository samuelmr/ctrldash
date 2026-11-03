// pm2 process definition: `pm2 start ecosystem.config.cjs` (first time),
// `pm2 reload ecosystem.config.cjs` after deploys
module.exports = {
    apps: [
        {
            name: 'Ctrl- dashboard',
            script: 'server/server.js',
            node_args: '--env-file-if-exists=.env',
            env: {
                PORT: 6872,
                NODE_ENV: 'production',
            },
        },
    ],
}
