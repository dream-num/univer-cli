# @univer/collab-gateway

面向多个 `.univer` 文件的本地 Collaboration SDK Gateway。每个已打开文件由 `GatewayFileRuntime` 组合：

- `@univer/univerfile-sqlite` 的 trunk、worktree、history 与 assets store；
- Collaboration SDK Service、Endpoint 和 Node Transport；
- Unit/Worktree control plane；
- lifecycle WebSocket；
- Viewer static assets。

Gateway 使用显式文件路径寻址。`/uf/<fileKey>` 中的 `fileKey` 是规范化绝对路径的 base64url 编码，每个 request
均携带目标 Univerfile，不存在隐式 active file。

内容读取和提交使用 Collaboration SDK 的 Snapshot/Comb/changeset contract；Worktree 状态变化使用 SDK
lifecycle。打开 v0/v1 Univerfile 时，统一 open seam 委托 `@univer/univerfile-sqlite` 执行安全升级。Gateway
不直接操作 SQLite schema，也不实现 browser content engine。

Word 导出请求可用 `options.doc.docxCurrentCopy: true` 显式生成当前清稿。Gateway 仅在转换器支持清稿且
导出成功后返回 `export.docxCurrentCopyApplied: true`。转换器缺少该能力时，任务失败且不生成下载文件。

Endpoint 通过 SDK `register(router)` 接入 HTTP 与 WebSocket 路由；连接跟踪包装保留路由参数，
并在连接关闭或打开失败时释放跟踪记录。

Windows 上，现有 optimize 路径在同一进程中生成并关闭 SQLite candidate 后再 rename／删除，仍受 libsql 0.5.29
prepared statement 文件锁限制，可能返回 EBUSY／EPERM；这是尚未解决的功能限制。格式识别／升级 helper 的退出隔离
不覆盖 optimizer。不要通过等待 GC 或忽略 cleanup 错误把 optimize 失败视为成功。

```bash
pnpm --filter @univer/collab-gateway typecheck
pnpm --filter @univer/collab-gateway test
```
