import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Monitor } from './monitor.mjs';

const appUri = 'ui://lan-gpu-monitor/dashboard.html';
const appMime = 'text/html;profile=mcp-app';
const uiExtension = 'io.modelcontextprotocol/ui';
const appResource = { uri: appUri, name: '内网 GPU 监控', mimeType: appMime };
const empty = { type: 'object', properties: {}, additionalProperties: false };
const appOnly = { ui: { visibility: ['app'] } };
const open = {
  name: 'open_dashboard',
  title: '内网 GPU 监控',
  description: '打开内网 GPU 监控面板。在面板中添加机器、输入 SSH 登录信息、查看显卡和 CPU 使用率。',
  inputSchema: empty,
  _meta: {
    ui: { resourceUri: appUri },
    'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: '内网 GPU 监控' }, { type: 'global', title: '内网 GPU 监控' }] },
  },
};
const state = { name: 'dashboard_state', description: '读取面板状态。', inputSchema: empty, _meta: appOnly };
const update = {
  name: 'dashboard_update',
  description: '处理面板发起的机器管理和 SSH 登录。',
  inputSchema: {
    type: 'object',
    properties: {
      action: { enum: ['add', 'edit_note', 'probe', 'trust', 'connect', 'reconnect', 'disconnect', 'forget', 'remove'] },
      id: { type: 'string' },
      ip: { type: 'string', maxLength: 80 },
      port: { type: 'integer', minimum: 1, maximum: 65535 },
      note: { type: 'string', maxLength: 80 },
      remember: { type: 'boolean' },
      username: { type: 'string', maxLength: 128 },
      password: { type: 'string', maxLength: 4096 },
      fingerprint: { type: 'string', maxLength: 64 },
    },
    required: ['action'],
    additionalProperties: false,
  },
  _meta: appOnly,
};

const monitor = new Monitor(process.env.PLUGIN_DATA);
const server = new Server({ name: 'lan-gpu-monitor', version: '1.1.0' }, { capabilities: { resources: {}, tools: {} } });
const supportsApp = () => Boolean(server.getClientCapabilities()?.extensions?.[uiExtension]);
const text = (value) => [{ type: 'text', text: value }];
server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: supportsApp() ? [open, state, update] : [open] }));
server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: supportsApp() ? [appResource] : [] }));
server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
  if (!supportsApp() || params.uri !== appUri) throw new Error('找不到监控面板资源。');
  return { contents: [{ ...appResource, text: readFileSync(join(__dirname, 'dashboard.html'), 'utf8') }] };
});
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    if (params.name === open.name) {
      return { content: text(supportsApp() ? '已打开内网 GPU 监控。请在面板上管理 SSH 连接。' : '请在 Antigravity App 2.34.0 或更新版本的「插件」菜单中打开内网 GPU 监控。') };
    }
    if (!supportsApp()) throw new Error('请在 Antigravity App 的监控面板中操作。');
    if (params.name === state.name) return { content: text('已读取监控状态。'), structuredContent: monitor.snapshot() };
    if (params.name === update.name) return { content: text('已更新监控状态。'), structuredContent: await monitor.update(params.arguments ?? {}) };
    throw new Error('找不到监控工具。');
  } catch (error) {
    const message = error.code ? '无法保存机器配置，请检查插件数据目录。' : error.message;
    return { isError: true, content: text(message) };
  }
});
server.onclose = () => monitor.close();
process.on('SIGTERM', () => { monitor.close(); process.exit(0); });
process.on('SIGINT', () => { monitor.close(); process.exit(0); });
server.connect(new StdioServerTransport()).catch(() => {
  monitor.close();
  console.error('无法启动内网 GPU 监控的 MCP 服务。');
  process.exitCode = 1;
});
