/**
 * 设置页模型表共用的快照类型。
 *
 * 原本在 quota/control.ts 里，ACP 与代理链路移除后只剩形状被 aistudio / vertex
 * 的 remote 服务引用，因此独立成文件，不再拖入控制面实现。
 */
import type { ModelCapacity } from '../adapter/model-settings.js'

export type ModelRow = { id: string; name: string; inputModalities?: readonly string[] } & ModelCapacity

export interface ModelSnapshot {
  status: 'ok' | 'error'
  models: ModelRow[]
  message?: string
}