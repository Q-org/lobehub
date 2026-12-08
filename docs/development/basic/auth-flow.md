# LobeHub Auth 认证流程时序图

## 核心组件

- **User**: 用户
- **UI**: Auth UI 组件 (SignInEmailStep, SignInPasswordStep, BetterAuthSignUpForm)
- **Hook**: 业务逻辑层 (useSignIn, useSignUp)
- **API**: Better Auth Client (signIn, signUp, requestPasswordReset)
- **Backend**: 后端 API (/api/auth/\*)
- **Storage**: LocalStorage (lastAuthProvider)
- **Browser**: 浏览器窗口操作

---

## 登录流程 (SignIn)

```mermaid
sequenceDiagram
    participant User as 用户
    participant UI as Auth UI组件
    participant Hook as useSignIn/useSignUp
    participant API as Better Auth Client
    participant Backend as 后端API
    participant Storage as LocalStorage
    participant Browser as 浏览器

    Note over User,Browser: 登录流程 (SignIn)

    User->>UI: 输入邮箱/用户名
    UI->>Hook: handleCheckUser(email)
    Hook->>Backend: POST /api/auth/resolve-username
    alt 是用户名
        Backend-->>Hook: 返回关联邮箱
    end

    Hook->>Backend: POST /api/auth/check-user
    Backend-->>Hook: {exists, hasPassword}

    alt 用户不存在
        Hook->>UI: 跳转到注册页 /signup
    else 有密码
        Hook->>UI: 切换到密码步骤 step='password'
        User->>UI: 输入密码
        UI->>Hook: handleSignIn(password)
        Hook->>API: signIn.email({email, password})
        API->>Backend: 验证凭据
        alt 验证成功
            Backend-->>API: 返回session
            API-->>Hook: onSuccess回调
            Hook->>Browser: window.location.href = callbackUrl
        else 需要邮箱验证(403)
            Backend-->>API: 403状态码
            Hook->>UI: 跳转到 /verify-email
        else 验证失败
            Backend-->>API: 错误信息
            API-->>Hook: error
            Hook->>UI: 显示错误提示
        end
    else 无密码且启用MagicLink
        Hook->>API: signIn.magicLink({email})
        API->>Backend: 发送魔法链接邮件
        Backend-->>API: 发送成功
        API-->>Hook: 成功响应
        Hook->>UI: 显示"邮件已发送"
    else 无密码且禁用MagicLink
        Hook->>UI: 设置isSocialOnly=true
        User->>UI: 点击社交登录
        UI->>Hook: handleSocialSignIn(provider)
        Hook->>Storage: 保存lastAuthProvider
        Hook->>API: signIn.social/oauth2({provider})
        API->>Backend: OAuth重定向
        Backend->>Browser: 跳转到OAuth提供商
        Browser->>User: 授权页面
        User->>Browser: 确认授权
        Browser->>Backend: OAuth回调
        Backend->>Browser: 跳转到 /oauth/callback/social
        Browser->>UI: OAuthCallback/Social.tsx
        UI->>Browser: postMessage到父窗口
        Browser->>Browser: 3秒后自动关闭窗口
    end
```

---

## 注册流程 (SignUp)

```mermaid
sequenceDiagram
    participant User as 用户
    participant UI as SignUp UI
    participant Hook as useSignUp
    participant API as Better Auth Client
    participant Backend as 后端API
    participant Browser as 浏览器

    Note over User,Browser: 注册流程 (SignUp)

    User->>UI: 填写注册表单
    UI->>Hook: handleSignUp(values)
    Hook->>API: signUp.email({email, password, name})
    API->>Backend: 创建用户
    alt 注册成功
        Backend-->>API: 创建成功
        alt 需要邮箱验证
            API-->>Hook: 成功响应
            Hook->>UI: 跳转到 /verify-email
        else 无需验证
            Hook->>Browser: window.location.href = onboardingUrl
        end
    else 邮箱已存在
        Backend-->>API: 23505错误码
        API-->>Hook: error.code='FAILED_TO_CREATE_USER'
        Hook->>UI: 显示"邮箱已存在"
    else 邮箱格式无效
        Backend-->>API: INVALID_EMAIL
        API-->>Hook: error
        Hook->>UI: 显示"邮箱格式无效"
    end
```

---

## 邮箱验证流程

```mermaid
sequenceDiagram
    participant User as 用户
    participant UI as VerifyEmail UI
    participant Email as 邮件客户端
    participant Backend as 后端API
    participant Browser as 浏览器

    Note over User,Browser: 邮箱验证流程

    User->>UI: 访问 /verify-email
    UI->>VerifyEmailContent: 显示验证说明
    User->>Email: 点击验证链接
    Email->>Backend: GET /api/auth/verify-email?token=xxx
    Backend->>Backend: 验证token并更新用户状态
    Backend->>Browser: 重定向到callbackUrl
```

---

## OAuth 回调处理

```mermaid
sequenceDiagram
    participant Parent as 父窗口(主应用)
    participant Popup as OAuth弹窗
    participant Backend as 后端API
    participant Provider as OAuth提供商

    Note over Parent,Provider: OAuth 回调处理

    Parent->>Popup: 打开OAuth授权窗口
    Popup->>Provider: 请求授权
    Provider->>User: 显示授权页面
    User->>Provider: 确认授权
    Provider->>Backend: OAuth回调
    Backend->>Popup: 跳转到 /oauth/callback/social
    Popup->>Popup: 解析URL参数(provider, error)
    alt 授权成功
        Popup->>Parent: postMessage({type:'SOCIAL_PROFILE_AUTH_CALLBACK', provider})
        Popup->>Popup: 3秒倒计时
        Popup->>Popup: 自动关闭窗口
    else 授权失败
        Popup->>Parent: postMessage({type:'SOCIAL_PROFILE_AUTH_ERROR', error})
        Popup->>UI: 显示错误信息
    end
```

---

## 关键代码位置

### 登录相关

- **入口组件**: `src/features/Auth/SignIn/index.tsx`
- **业务逻辑**: `src/features/Auth/SignIn/useSignIn.ts`
- **邮箱步骤**: `src/features/Auth/SignIn/SignInEmailStep.tsx`
- **密码步骤**: `src/features/Auth/SignIn/SignInPasswordStep.tsx`

### 注册相关

- **入口组件**: `src/features/Auth/SignUp/index.tsx`
- **业务逻辑**: `src/features/Auth/SignUp/useSignUp.ts`
- **注册表单**: `src/features/Auth/SignUp/BetterAuthSignUpForm.tsx`

### OAuth 相关

- **守卫组件**: `src/features/Auth/OAuthGuard.tsx`
- **回调处理**: `src/features/Auth/OAuthCallback/Social.tsx`
- **设备授权**: `src/features/Auth/OAuthDevice/`

### 邮箱验证

- **验证页面**: `src/features/Auth/VerifyEmail/index.tsx`
- **验证内容**: `src/features/Auth/VerifyEmail/VerifyEmailContent.tsx`

### 其他

- **重置密码**: `src/features/Auth/ResetPassword/`
- **市场回调**: `src/features/Auth/MarketAuthCallback/`
- **错误处理**: `src/features/Auth/AuthError/`

---

## 核心依赖

- **Better Auth**: 认证框架 (`@/libs/better-auth/auth-client`)
- **React Router**: 路由管理 (`react-router`)
- **Antd**: UI 组件库 (`antd`)
- **Zustand**: 状态管理 (`useAuthServerConfigStore`)
- **i18next**: 国际化 (`react-i18next`)

---

生成时间: 2026-07-03
