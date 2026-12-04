import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { createApp } from './server/app.js';
import { timingSafeTokenEqual, validateUuid } from './server/security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIST = path.join(__dirname, 'frontend', 'dist');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const { app, store, settings, recordMonitoringSample } = createApp({
  frontendDist: FRONTEND_DIST,
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  try {
    const reqUrl = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    const match = reqUrl.pathname.match(/^\/api\/monitoring\/ws\/([^/]+)$/);
    if (!match) {
      socket.destroy();
      return;
    }

    if (settings.monitoringApiToken) {
      const token =
        reqUrl.searchParams.get('token') ||
        request.headers['x-monitoring-token'] ||
        '';
      if (!timingSafeTokenEqual(token.trim(), settings.monitoringApiToken)) {
        wss.handleUpgrade(request, socket, head, (ws) => {
          ws.close(4001, 'Unauthorized monitoring connection');
        });
        return;
      }
    }

    let normDepId;
    try {
      normDepId = validateUuid(decodeURIComponent(match[1]), 'deployment_id');
    } catch {
      wss.handleUpgrade(request, socket, head, (ws) => {
        ws.close(4000, 'Invalid deployment_id format');
      });
      return;
    }

    if (!store.deployments.has(normDepId)) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        ws.close(4004, 'Deployment not found');
      });
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      const sendSample = () => {
        const dep = store.deployments.get(normDepId);
        if (!dep || ws.readyState !== ws.OPEN) return;
        const { metric, healthCheck } = recordMonitoringSample(dep);
        ws.send(JSON.stringify({ type: 'telemetry', metric, health: healthCheck }));
      };

      sendSample();
      const timer = setInterval(sendSample, 3000);

      ws.on('message', (data) => {
        if (String(data).trim().toLowerCase() === 'ping' && ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
      });

      ws.on('close', () => clearInterval(timer));
      ws.on('error', () => clearInterval(timer));
    });
  } catch {
    socket.destroy();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`AutoHealCloud server listening on http://${HOST}:${PORT}`);
});
