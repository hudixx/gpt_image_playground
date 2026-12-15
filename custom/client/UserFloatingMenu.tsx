import { type FormEvent, useEffect, useState } from 'react'
import {
  changeOwnPassword,
  createAdminUser,
  CustomApiError,
  deleteAdminUser,
  listAdminUsers,
  updateAdminUser,
} from './api'
import { type CustomLocale, tCustom } from './i18n'
import { type CustomUser, type CustomUserRole, type RemoteStorageSnapshot } from './types'

interface UserFloatingMenuProps {
  locale: CustomLocale
  user: CustomUser
  snapshot: RemoteStorageSnapshot
  onReloadConfig: () => Promise<void>
  onRetrySave: () => Promise<void>
  onForceOverwrite: () => Promise<void>
  onLogout: () => Promise<void>
  onSessionExpiredConfirm: () => void
}

/** 根据同步状态映射胶囊指示点颜色与文案 */
function getStatusBadge(locale: CustomLocale, status: RemoteStorageSnapshot['status']) {
  if (status === 'saving') return { dot: 'bg-blue-500 animate-pulse', label: tCustom(locale, 'syncSaving') }
  if (status === 'saved') return { dot: 'bg-emerald-500', label: tCustom(locale, 'syncSaved') }
  if (status === 'conflict') return { dot: 'bg-amber-500', label: tCustom(locale, 'syncConflict') }
  if (status === 'syntax_error' || status === 'error') return { dot: 'bg-red-500', label: tCustom(locale, status === 'syntax_error' ? 'syncSyntaxError' : 'syncError') }
  return { dot: 'bg-gray-400', label: tCustom(locale, 'syncIdle') }
}

/**
 * 渲染在自定义外壳层的独立用户悬浮胶囊及相关管理/冲突弹窗。
 * 与上游所有业务 UI 组件完全解耦（0 行改动上游组件）。
 */
export function UserFloatingMenu({
  locale,
  user,
  snapshot,
  onReloadConfig,
  onRetrySave,
  onForceOverwrite,
  onLogout,
  onSessionExpiredConfirm,
}: UserFloatingMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [busyAction, setBusyAction] = useState(false)

  // 修改自身密码弹窗状态
  const [passwordModalOpen, setPasswordModalOpen] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordFeedback, setPasswordFeedback] = useState<{ type: 'error' | 'ok'; text: string } | null>(null)

  // 管理员用户管理弹窗状态
  const [usersModalOpen, setUsersModalOpen] = useState(false)
  const [usersList, setUsersList] = useState<CustomUser[]>([])
  const [usersLoading, setUsersLoading] = useState(false)
  const [usersError, setUsersError] = useState<string | null>(null)
  const [newUsername, setNewUsername] = useState('')
  const [newUserPassword, setNewUserPassword] = useState('')
  const [newUserRole, setNewUserRole] = useState<CustomUserRole>('user')
  const [resetTarget, setResetTarget] = useState<CustomUser | null>(null)
  const [resetPasswordVal, setResetPasswordVal] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<CustomUser | null>(null)

  const badge = getStatusBadge(locale, snapshot.status)

  /** 打开管理员面板时刷新最新用户清单 */
  async function loadUsers() {
    setUsersLoading(true)
    setUsersError(null)
    try {
      const res = await listAdminUsers()
      setUsersList(res.users)
    } catch (err) {
      setUsersError(err instanceof CustomApiError ? err.message : '加载用户清单失败')
    } finally {
      setUsersLoading(false)
    }
  }

  useEffect(() => {
    if (usersModalOpen) {
      void loadUsers()
    }
  }, [usersModalOpen])

  /** 提交修改当前用户密码 */
  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (newPassword !== confirmPassword) {
      setPasswordFeedback({ type: 'error', text: tCustom(locale, 'passwordMismatch') })
      return
    }
    setBusyAction(true)
    setPasswordFeedback(null)
    try {
      await changeOwnPassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordFeedback({ type: 'ok', text: tCustom(locale, 'passwordChanged') })
    } catch (err) {
      setPasswordFeedback({
        type: 'error',
        text: err instanceof CustomApiError ? err.message : '修改密码失败',
      })
    } finally {
      setBusyAction(false)
    }
  }

  /** 管理员创建新用户 */
  async function handleCreateUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusyAction(true)
    setUsersError(null)
    try {
      await createAdminUser({
        username: newUsername.trim(),
        password: newUserPassword,
        role: newUserRole,
      })
      setNewUsername('')
      setNewUserPassword('')
      setNewUserRole('user')
      await loadUsers()
    } catch (err) {
      setUsersError(err instanceof CustomApiError ? err.message : '创建用户失败')
    } finally {
      setBusyAction(false)
    }
  }

  /** 管理员切换启用/停用或角色 */
  async function handleUpdateUser(targetId: string, patch: { enabled?: boolean; role?: CustomUserRole; password?: string }) {
    setBusyAction(true)
    setUsersError(null)
    try {
      await updateAdminUser(targetId, patch)
      setResetTarget(null)
      setResetPasswordVal('')
      await loadUsers()
    } catch (err) {
      setUsersError(err instanceof CustomApiError ? err.message : '更新用户失败')
    } finally {
      setBusyAction(false)
    }
  }

  /** 管理员确认删除用户（配置文件后端自动归档） */
  async function handleConfirmDeleteUser() {
    if (!deleteTarget) return
    setBusyAction(true)
    setUsersError(null)
    try {
      await deleteAdminUser(deleteTarget.id)
      setDeleteTarget(null)
      await loadUsers()
    } catch (err) {
      setUsersError(err instanceof CustomApiError ? err.message : '删除用户失败')
    } finally {
      setBusyAction(false)
    }
  }

  return (
    <>
      {/* 独立悬浮用户胶囊（层级低于上游弹窗，不阻挡原应用交互） */}
      <div className="fixed bottom-3 right-3 z-[95] flex flex-col items-end">
        {menuOpen && (
          <div className="mb-2 w-60 rounded-xl border border-gray-200 bg-white/95 p-1.5 text-xs shadow-lg backdrop-blur dark:border-gray-700 dark:bg-gray-900/95">
            <div className="border-b border-gray-100 px-2.5 py-2 dark:border-gray-800">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-gray-900 dark:text-gray-100">{user.username}</span>
                <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                  {user.role === 'admin' ? tCustom(locale, 'roleAdmin') : tCustom(locale, 'roleUser')}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-gray-400">
                <span className={`inline-block h-2 w-2 rounded-full ${badge.dot}`} />
                <span className="truncate">{badge.label}</span>
              </div>
              {snapshot.status === 'error' && snapshot.errorMessage && (
                <p className="mt-1 break-words text-[11px] text-red-600 dark:text-red-400">{snapshot.errorMessage}</p>
              )}
            </div>

            <div className="mt-1 space-y-0.5">
              {snapshot.status === 'error' && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => {
                    setMenuOpen(false)
                    void onRetrySave()
                  }}
                  className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-amber-700 transition hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/40"
                >
                  {tCustom(locale, 'retrySave')}
                </button>
              )}

              <button
                type="button"
                disabled={busyAction}
                onClick={() => {
                  setMenuOpen(false)
                  void onReloadConfig()
                }}
                className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-gray-700 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                {tCustom(locale, 'reloadConfig')}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  setPasswordFeedback(null)
                  setPasswordModalOpen(true)
                }}
                className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-gray-700 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                {tCustom(locale, 'changePassword')}
              </button>

              {user.role === 'admin' && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false)
                    setUsersModalOpen(true)
                  }}
                  className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-gray-700 transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
                >
                  {tCustom(locale, 'manageUsers')}
                </button>
              )}

              <div className="my-1 border-t border-gray-100 dark:border-gray-800" />

              <button
                type="button"
                disabled={busyAction}
                onClick={async () => {
                  setBusyAction(true)
                  setMenuOpen(false)
                  await onLogout()
                }}
                className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-red-600 transition hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
              >
                {busyAction ? tCustom(locale, 'loggingOut') : tCustom(locale, 'logout')}
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => setMenuOpen((prev) => !prev)}
          className="flex items-center gap-2 rounded-full border border-gray-200/90 bg-white/90 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-md backdrop-blur transition hover:bg-white dark:border-gray-700/90 dark:bg-gray-900/90 dark:text-gray-200 dark:hover:bg-gray-900"
        >
          <span className={`inline-block h-2 w-2 rounded-full ${badge.dot}`} />
          <span className="max-w-[96px] truncate">{user.username}</span>
          <svg
            viewBox="0 0 20 20"
            className={`h-3.5 w-3.5 text-gray-400 transition-transform ${menuOpen ? 'rotate-180' : ''}`}
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.168l3.71-3.938a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
              clipRule="evenodd"
            />
          </svg>
        </button>
      </div>

      {/* 修改自身密码弹窗 */}
      {passwordModalOpen && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-gray-200 bg-white p-5 shadow-xl dark:border-gray-800 dark:bg-gray-900">
            <h3 className="text-sm font-semibold">{tCustom(locale, 'changePassword')}</h3>
            <form onSubmit={handleChangePassword} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-gray-600 dark:text-gray-300">{tCustom(locale, 'currentPassword')}</label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-gray-600 dark:text-gray-300">{tCustom(locale, 'newPassword')}</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-gray-600 dark:text-gray-300">{tCustom(locale, 'confirmPassword')}</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm dark:border-gray-700 dark:bg-gray-950"
                />
              </div>

              {passwordFeedback && (
                <div
                  className={`rounded-lg px-3 py-2 ${
                    passwordFeedback.type === 'ok'
                      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
                  }`}
                >
                  {passwordFeedback.text}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPasswordModalOpen(false)}
                  className="rounded-lg border border-gray-300 px-3 py-1.5 dark:border-gray-700"
                >
                  {tCustom(locale, 'close')}
                </button>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="rounded-lg bg-gray-900 px-3.5 py-1.5 font-medium text-white disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900"
                >
                  {tCustom(locale, 'save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 管理员用户管理弹窗 */}
      {usersModalOpen && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4">
          <div className="flex max-h-[85vh] w-full max-w-xl flex-col rounded-2xl border border-gray-200 bg-white p-5 shadow-xl dark:border-gray-800 dark:bg-gray-900">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{tCustom(locale, 'usersTitle')}</h3>
              <button
                type="button"
                onClick={() => setUsersModalOpen(false)}
                className="rounded-lg px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800"
              >
                {tCustom(locale, 'close')}
              </button>
            </div>

            {/* 新增用户表单 */}
            <form onSubmit={handleCreateUser} className="mt-4 rounded-xl border border-gray-200 p-3 dark:border-gray-800">
              <div className="mb-2 text-xs font-medium text-gray-700 dark:text-gray-300">{tCustom(locale, 'addUserSection')}</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <input
                  type="text"
                  required
                  value={newUsername}
                  onChange={(e) => setNewUsername(e.target.value)}
                  placeholder={tCustom(locale, 'usernamePlaceholder')}
                  className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs dark:border-gray-700 dark:bg-gray-950"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newUserPassword}
                  onChange={(e) => setNewUserPassword(e.target.value)}
                  placeholder={tCustom(locale, 'newPassword')}
                  className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs dark:border-gray-700 dark:bg-gray-950"
                />
                <select
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value as CustomUserRole)}
                  className="rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs dark:border-gray-700 dark:bg-gray-950"
                >
                  <option value="user">{tCustom(locale, 'roleUser')}</option>
                  <option value="admin">{tCustom(locale, 'roleAdmin')}</option>
                </select>
                <button
                  type="submit"
                  disabled={busyAction}
                  className="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-gray-100 dark:text-gray-900"
                >
                  {tCustom(locale, 'addUserBtn')}
                </button>
              </div>
            </form>

            {usersError && (
              <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
                {usersError}
              </div>
            )}

            {/* 重置密码内联确认栏 */}
            {resetTarget && (
              <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs dark:border-amber-900/60 dark:bg-amber-950/30">
                <p className="mb-2 text-amber-900 dark:text-amber-200">
                  {tCustom(locale, 'resetPasswordPrompt', { username: resetTarget.username })}
                </p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    minLength={6}
                    value={resetPasswordVal}
                    onChange={(e) => setResetPasswordVal(e.target.value)}
                    placeholder={tCustom(locale, 'newPassword')}
                    className="flex-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs dark:border-amber-800 dark:bg-gray-950"
                  />
                  <button
                    type="button"
                    disabled={busyAction || resetPasswordVal.length < 6}
                    onClick={() => void handleUpdateUser(resetTarget.id, { password: resetPasswordVal })}
                    className="rounded-lg bg-amber-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  >
                    {tCustom(locale, 'save')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setResetTarget(null)
                      setResetPasswordVal('')
                    }}
                    className="rounded-lg border border-gray-300 px-2.5 py-1.5 dark:border-gray-700"
                  >
                    {tCustom(locale, 'cancel')}
                  </button>
                </div>
              </div>
            )}

            {/* 删除用户二次确认栏 */}
            {deleteTarget && (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs dark:border-red-900/60 dark:bg-red-950/30">
                <p className="text-red-800 dark:text-red-200">
                  {tCustom(locale, 'deleteUserConfirm', { username: deleteTarget.username })}
                </p>
                <div className="mt-2.5 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(null)}
                    className="rounded-lg border border-gray-300 px-2.5 py-1.5 dark:border-gray-700"
                  >
                    {tCustom(locale, 'cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleConfirmDeleteUser()}
                    className="rounded-lg bg-red-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
                  >
                    {tCustom(locale, 'actionDelete')}
                  </button>
                </div>
              </div>
            )}

            {/* 用户列表 */}
            <div className="mt-3 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
              {usersLoading ? (
                <div className="py-6 text-center text-xs text-gray-500">...</div>
              ) : usersList.length === 0 ? (
                <div className="py-6 text-center text-xs text-gray-500">{tCustom(locale, 'userListEmpty')}</div>
              ) : (
                <div className="divide-y divide-gray-100 dark:divide-gray-800">
                  {usersList.map((item) => (
                    <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-gray-900 dark:text-gray-100">{item.username}</span>
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                          {item.role === 'admin' ? tCustom(locale, 'roleAdmin') : tCustom(locale, 'roleUser')}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] ${
                            item.enabled
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : 'bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400'
                          }`}
                        >
                          {item.enabled ? tCustom(locale, 'statusEnabled') : tCustom(locale, 'statusDisabled')}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void handleUpdateUser(item.id, { role: item.role === 'admin' ? 'user' : 'admin' })}
                          className="rounded border border-gray-200 px-2 py-1 text-[11px] hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
                        >
                          {item.role === 'admin' ? tCustom(locale, 'actionMakeUser') : tCustom(locale, 'actionMakeAdmin')}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => void handleUpdateUser(item.id, { enabled: !item.enabled })}
                          className="rounded border border-gray-200 px-2 py-1 text-[11px] hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
                        >
                          {item.enabled ? tCustom(locale, 'actionDisable') : tCustom(locale, 'actionEnable')}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction}
                          onClick={() => {
                            setDeleteTarget(null)
                            setResetTarget(item)
                            setResetPasswordVal('')
                          }}
                          className="rounded border border-gray-200 px-2 py-1 text-[11px] hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
                        >
                          {tCustom(locale, 'actionResetPassword')}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction || item.id === user.id}
                          onClick={() => {
                            setResetTarget(null)
                            setDeleteTarget(item)
                          }}
                          className="rounded border border-red-200 px-2 py-1 text-[11px] text-red-600 hover:bg-red-50 disabled:opacity-40 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
                        >
                          {tCustom(locale, 'actionDelete')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 409 配置版本冲突弹窗 */}
      {snapshot.status === 'conflict' && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-5 shadow-xl dark:border-gray-800 dark:bg-gray-900">
            <h3 className="text-sm font-semibold text-amber-700 dark:text-amber-300">{tCustom(locale, 'conflictTitle')}</h3>
            <p className="mt-2 text-xs leading-relaxed text-gray-600 dark:text-gray-300">{tCustom(locale, 'conflictDesc')}</p>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => void onForceOverwrite()}
                className="rounded-lg border border-amber-300 px-3.5 py-2 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/40"
              >
                {tCustom(locale, 'conflictForce')}
              </button>
              <button
                type="button"
                onClick={() => void onReloadConfig()}
                className="rounded-lg bg-gray-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-gray-800 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
              >
                {tCustom(locale, 'conflictReload')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 422 服务端 JSON 语法损坏保护弹窗 */}
      {snapshot.status === 'syntax_error' && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-red-200 bg-white p-5 shadow-xl dark:border-red-900/60 dark:bg-gray-900">
            <h3 className="text-sm font-semibold text-red-700 dark:text-red-300">{tCustom(locale, 'syntaxErrorTitle')}</h3>
            <p className="mt-2 text-xs leading-relaxed text-gray-600 dark:text-gray-300">{tCustom(locale, 'syntaxErrorDesc')}</p>
            {snapshot.errorMessage && (
              <pre className="mt-3 max-h-32 overflow-auto rounded-lg bg-gray-100 p-2.5 text-[11px] text-red-700 dark:bg-gray-950 dark:text-red-300">
                {snapshot.errorMessage}
              </pre>
            )}
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => void onReloadConfig()}
                className="rounded-lg bg-gray-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-gray-800 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
              >
                {tCustom(locale, 'recheckConfig')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 401 运行期间登录失效弹窗 */}
      {snapshot.status === 'unauthorized' && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-gray-200 bg-white p-5 shadow-xl dark:border-gray-800 dark:bg-gray-900">
            <h3 className="text-sm font-semibold">{tCustom(locale, 'unauthorizedTitle')}</h3>
            <p className="mt-2 text-xs leading-relaxed text-gray-600 dark:text-gray-300">{tCustom(locale, 'unauthorizedDesc')}</p>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={onSessionExpiredConfirm}
                className="rounded-lg bg-gray-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-gray-800 dark:bg-gray-100 dark:text-gray-900 dark:hover:bg-gray-200"
              >
                {tCustom(locale, 'reloginBtn')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
