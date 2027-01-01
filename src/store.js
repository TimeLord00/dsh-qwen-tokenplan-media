import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDefaultConfig, normalizeConfig } from './config.js'

export function defaultConfigPath() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(dshHome, 'storages', 'dsh-qwen-tokenplan-media', 'config.json')
}

export class ConfigStore {
  constructor(filePath = defaultConfigPath()) {
    this.filePath = filePath
  }

  load() {
    try {
      const text = fs.readFileSync(this.filePath, 'utf8')
      return normalizeConfig(JSON.parse(text))
    } catch (error) {
      if (error?.code === 'ENOENT') return createDefaultConfig()
      if (error instanceof SyntaxError) {
        throw new Error(`dsh-qwen-tokenplan-media 配置文件不是有效 JSON：${this.filePath}（${error.message}）`)
      }
      throw error
    }
  }

  save(config) {
    const normalized = normalizeConfig(config)
    const dir = path.dirname(this.filePath)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${this.filePath}.${process.pid}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, this.filePath)
    return normalized
  }

  update(mutator) {
    const current = this.load()
    const next = mutator(current) ?? current
    return this.save(next)
  }
}
