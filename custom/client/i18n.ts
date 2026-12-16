/**
 * 自托管扩展外壳层的轻量中英文双语文案。
 * 自动跟随浏览器语言或已同步的语言偏好，不侵入上游 translation.json。
 */

export type CustomLocale = 'zh-CN' | 'en'

/** 根据本地偏好与浏览器语言解析当前应展示的文案语言 */
export function resolveCustomLocale(): CustomLocale {
  if (typeof window !== 'undefined') {
    const stored = window.localStorage.getItem('playground-language')
    if (stored === 'zh-CN') return 'zh-CN'
    if (stored === 'en') return 'en'
    const navLang = (navigator.language || '').toLowerCase()
    if (navLang.startsWith('zh')) return 'zh-CN'
    if (navLang) return 'en'
  }
  return 'zh-CN'
}

const MESSAGES = {
  'zh-CN': {
    appTitle: 'GPT Image Playground',
    loginSubtitle: '登录后加载你的专属 JSON 配置文件',
    username: '用户名',
    usernamePlaceholder: '请输入用户名',
    password: '密码',
    passwordPlaceholder: '请输入密码',
    loginButton: '登录',
    loggingIn: '正在登录...',
    notInitializedHint: '当前尚未初始化管理员账号。请在服务端设置 CUSTOM_ADMIN_USERNAME / CUSTOM_ADMIN_PASSWORD 环境变量重启，或运行运维 CLI 创建管理员。',
    loadingSession: '正在检查登录状态与配置...',
    loadingApp: '正在加载应用...',
    migrationTitle: '检测到浏览器本地旧配置',
    migrationDesc: '你当前账号在服务端尚未创建 JSON 配置文件，但检测到该浏览器缓存中保留了旧版配置（共 {{count}} 个 API 配置）。',
    migrationApiKeyNote: '确认导入后，配置将上传保存至你的服务端 JSON 配置文件，并立即清理浏览器中的明文旧缓存。',
    migrationLegacyDbHint: '提示：同时检测到浏览器原版默认库中有 {{tasks}} 条历史任务、{{convs}} 条对话记录。当前已按用户隔离本地工作区，旧历史记录仍安全保留在原库中，不会丢失，如需迁移可使用应用内 ZIP 备份导入/导出。',
    migrationConfirm: '导入到我的服务端 JSON',
    migrationSkip: '跳过，使用空白配置',
    migrating: '正在导入...',
    roleAdmin: '管理员',
    roleUser: '用户',
    syncSaved: '配置已同步',
    syncSaving: '正在保存配置...',
    syncIdle: '配置已就绪',
    syncError: '保存失败',
    syncConflict: '配置存在冲突',
    syncSyntaxError: '服务端 JSON 语法错误',
    reloadConfig: '重新加载服务端配置',
    retrySave: '重试保存配置',
    changePassword: '修改密码',
    manageUsers: '用户管理',
    logout: '退出登录',
    loggingOut: '正在退出...',
    currentPassword: '当前密码',
    newPassword: '新密码（至少 6 位）',
    confirmPassword: '确认新密码',
    passwordMismatch: '两次输入的新密码不一致',
    passwordChanged: '密码已更新，其他设备的登录会话已失效',
    save: '保存',
    cancel: '取消',
    close: '关闭',
    usersTitle: '用户管理',
    addUserSection: '新增用户',
    addUserBtn: '创建用户',
    userListEmpty: '暂无用户',
    statusEnabled: '启用',
    statusDisabled: '已停用',
    actionEnable: '启用',
    actionDisable: '停用',
    actionResetPassword: '重置密码',
    actionDelete: '删除',
    actionMakeAdmin: '设为管理员',
    actionMakeUser: '设为普通用户',
    resetPasswordPrompt: '为用户“{{username}}”设置新密码（至少 6 位）：',
    deleteUserConfirm: '确认删除用户“{{username}}”？删除后会立即吊销其会话，其服务端 JSON 配置文件将自动归档备份而不会直接丢失。',
    conflictTitle: '检测到配置文件版本冲突',
    conflictDesc: '你的服务端 JSON 配置文件已在服务器手工修改或在其他终端更新。为防止静默覆盖最新改动，请选择处理方式：',
    conflictReload: '重新加载服务端最新配置',
    conflictForce: '用当前页面配置强制覆盖',
    syntaxErrorTitle: '服务端 JSON 配置文件语法损坏',
    syntaxErrorDesc: '系统已阻止覆盖原文件以保护你的配置。请在服务器修复该 JSON 文件的语法错误后点击“重新检查”。',
    recheckConfig: '重新检查并加载',
    unauthorizedTitle: '登录状态已失效',
    unauthorizedDesc: '你的会话已过期、密码已修改或账号已被停用，请重新登录。',
    reloginBtn: '返回登录页',
    loadConfigFailed: '读取服务端配置失败',
    retry: '重试',
    agentImageBudget: '无法将本次发送给文本模型的图片压缩到 6 MB 以内，请缩小图片或减少图片数量',
    agentImageMask: '遮罩和底图需要保持原样，图片总量超出 6 MB。请缩小底图后重绘遮罩，或使用混合模式。',
    agentImageFormat: '图片总量超出 6 MB，无法安全压缩此格式。请使用静态 PNG、JPEG 或 WebP 图片。',
    agentImageDecode: '文本模型的图片处理失败，请检查图片能否正常打开，或缩小后重试',
  },
  en: {
    appTitle: 'GPT Image Playground',
    loginSubtitle: 'Sign in to load your personal JSON configuration',
    username: 'Username',
    usernamePlaceholder: 'Enter username',
    password: 'Password',
    passwordPlaceholder: 'Enter password',
    loginButton: 'Sign in',
    loggingIn: 'Signing in...',
    notInitializedHint: 'No admin user has been initialized yet. Set CUSTOM_ADMIN_USERNAME / CUSTOM_ADMIN_PASSWORD on the server or run the admin CLI to create one.',
    loadingSession: 'Checking session and configuration...',
    loadingApp: 'Loading application...',
    migrationTitle: 'Local browser configuration detected',
    migrationDesc: 'Your server JSON config is currently empty, while legacy browser cache configuration was found ({{count}} API profiles).',
    migrationApiKeyNote: 'Once imported, it will be saved to your server JSON file and cleared from local browser storage.',
    migrationLegacyDbHint: 'Note: Legacy browser history ({{tasks}} tasks, {{convs}} conversations) was also detected in the default IndexedDB. Workspace data is now isolated per user; old records remain untouched and can be migrated via built-in ZIP backup if needed.',
    migrationConfirm: 'Import to my server JSON',
    migrationSkip: 'Skip and start fresh',
    migrating: 'Importing...',
    roleAdmin: 'Admin',
    roleUser: 'User',
    syncSaved: 'Config synced',
    syncSaving: 'Saving config...',
    syncIdle: 'Config ready',
    syncError: 'Save failed',
    syncConflict: 'Config conflict',
    syncSyntaxError: 'Server JSON syntax error',
    reloadConfig: 'Reload server config',
    retrySave: 'Retry save',
    changePassword: 'Change password',
    manageUsers: 'Manage users',
    logout: 'Sign out',
    loggingOut: 'Signing out...',
    currentPassword: 'Current password',
    newPassword: 'New password (min 6 chars)',
    confirmPassword: 'Confirm new password',
    passwordMismatch: 'New passwords do not match',
    passwordChanged: 'Password updated. Other sessions have been revoked.',
    save: 'Save',
    cancel: 'Cancel',
    close: 'Close',
    usersTitle: 'User management',
    addUserSection: 'Create user',
    addUserBtn: 'Create',
    userListEmpty: 'No users found',
    statusEnabled: 'Active',
    statusDisabled: 'Disabled',
    actionEnable: 'Enable',
    actionDisable: 'Disable',
    actionResetPassword: 'Reset password',
    actionDelete: 'Delete',
    actionMakeAdmin: 'Make admin',
    actionMakeUser: 'Set as user',
    resetPasswordPrompt: 'Enter a new password for "{{username}}" (min 6 chars):',
    deleteUserConfirm: 'Delete user "{{username}}"? Their active sessions will be revoked and their server JSON config will be archived automatically.',
    conflictTitle: 'Configuration conflict detected',
    conflictDesc: 'Your server JSON config was edited manually or updated from another device. Choose how to proceed without silently overwriting changes:',
    conflictReload: 'Reload latest server config',
    conflictForce: 'Force overwrite with current page',
    syntaxErrorTitle: 'Server JSON config syntax error',
    syntaxErrorDesc: 'Automatic saving has been paused to protect your file. Fix the JSON syntax on the server and click Recheck.',
    recheckConfig: 'Recheck and reload',
    unauthorizedTitle: 'Session expired',
    unauthorizedDesc: 'Your session has expired, password changed, or account was disabled. Please sign in again.',
    reloginBtn: 'Back to sign in',
    loadConfigFailed: 'Failed to load server configuration',
    retry: 'Retry',
    agentImageBudget: 'Images for this text request could not fit within 6 MB. Try smaller or fewer images.',
    agentImageMask: 'The mask and its original image must stay intact. To fit within 6 MB, resize the image and redraw the mask or use hybrid mode.',
    agentImageFormat: 'The images exceed 6 MB and this format cannot be compressed safely. Use static PNG, JPEG or WebP images.',
    agentImageDecode: 'Could not prepare images for the text model. Check that they open correctly or try smaller images.',
  },
} as const

export type CustomMessageKey = keyof typeof MESSAGES['zh-CN']

/** 获取双语文案并替换简单的 {{var}} 占位符 */
export function tCustom(
  locale: CustomLocale,
  key: CustomMessageKey,
  vars?: Record<string, string | number>,
): string {
  let text: string = MESSAGES[locale][key]
  if (!vars) return text
  for (const [k, v] of Object.entries(vars)) {
    text = text.replace(`{{${k}}}`, String(v))
  }
  return text
}
