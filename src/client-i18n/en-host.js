/** Host 回传的固定状态文本：命中则翻译，动态拼接的文本原样显示。 */
const EN_HOST = {
  'Cloud Monitoring 仅显示部分采样。': 'Cloud Monitoring returned more samples than this panel can display.',
  '价格目录读取超时，请重试。': 'The pricing catalog request timed out. Try again.',
  '价格目录返回了重复分页。': 'The pricing catalog returned a duplicate page token.',
  '价格目录超过读取上限。': 'The pricing catalog exceeded the read limit.',
  '请先配置 Vertex AI 项目再读取价格。': 'Configure a Vertex AI project before loading pricing.',
  '无法读取价格目录，请检查凭据和网络。': 'Could not load pricing. Check credentials and network connectivity.',
  '设置服务已卸载': 'The settings service has been unloaded',
  '连接已取消': 'Connection cancelled',
  '账户控制服务未就绪': 'The account control service is not ready',
  '模型管理服务未就绪': 'The model management service is not ready',
  'Vertex AI 服务账号密钥不可用；请检查宿主上的绝对路径和 service_account JSON，或确认密钥仍有效。': 'Vertex AI cannot use this service account key. Check the absolute path on the host, the service_account JSON format, and whether the key is still valid.',
  'Vertex AI 无法使用 GOOGLE_APPLICATION_CREDENTIALS；请检查宿主环境中的文件路径、凭据内容或密钥有效性。': 'Vertex AI cannot use GOOGLE_APPLICATION_CREDENTIALS. Check the path in the host environment, the credential format, and whether the key is still valid.',
}
