/** Host 回传的固定状态文本：命中则翻译，动态拼接的文本原样显示。 */
const EN_HOST = {
  'Vertex AI 配置已变更，请重新检查凭据。': 'The Vertex AI settings changed. Check credentials again.',
  '无法验证 Vertex AI 凭据，请检查所选来源和宿主网络。': 'Could not verify Vertex AI credentials. Check the selected source and the host network.',
  'Vertex AI 无法从 gcloud ADC 获取令牌，请确认 DSH 宿主已安装 gcloud，并由同一系统用户完成 gcloud auth application-default login。': 'Vertex AI could not obtain a token using gcloud ADC. Install gcloud on the DSH host and run gcloud auth application-default login as the same system user.',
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
  'Vertex AI 无法使用默认 ADC 文件，请检查本机应用默认凭据或重新配置凭据来源。': 'Vertex AI cannot use the default ADC file. Check the host application default credentials or select another credential source.',
}
