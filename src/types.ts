export interface ClipItem {
  id: string
  value: string
  note: string
  sensitive: boolean
  pairId: string | null
  pairSide: 'left' | 'right' | null
  createdAt: string
  updatedAt: string
}

export interface WindowGeometry {
  x: number
  y: number
  width: number
  height: number
}

export type AppTheme = 'dark' | 'light'

export interface AppSettings {
  alwaysOnTop: boolean
  theme: AppTheme
  directDragPaste: boolean
  geometry: WindowGeometry | null
}

export interface SettingsLoad {
  settings: AppSettings
  warning: string | null
}
