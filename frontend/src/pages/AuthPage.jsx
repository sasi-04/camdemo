import { useEffect, useState } from 'react'
import FormInput from '../components/FormInput'
import AuthMessage from '../components/AuthMessage'
import { BrandLogo, ThemeSwitcher } from '../components/ui'
import { loginUser, registerUser } from '../services/authService'

function AuthPage({ onLogin, initialNotice = '' }) {
  const [mode, setMode] = useState('login')

  const [formData, setFormData] = useState({
    username: '',
    password: '',
    full_name: '',
    phone_number: '',
    age: '',
  })

  const [message, setMessage] = useState(initialNotice)
  const [messageType, setMessageType] = useState(initialNotice ? 'error' : 'success')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (initialNotice) {
      setMessage(initialNotice)
      setMessageType('error')
    }
  }, [initialNotice])

  const isRegister = mode === 'register'

  function handleChange(event) {
    const { name, value } = event.target

    setFormData((previous) => ({
      ...previous,
      [name]: value,
    }))

    setMessage('')
  }

  function switchMode(nextMode) {
    setMode(nextMode)
    setMessage('')
    setMessageType('success')

    setFormData({
      username: '',
      password: '',
      full_name: '',
      phone_number: '',
      age: '',
    })
  }

  async function handleSubmit(event) {
    event.preventDefault()

    setMessage('')
    setLoading(true)

    try {
      if (isRegister) {
        const registeredUsername = formData.username.trim()
        const result = await registerUser({
          username: registeredUsername,
          password: formData.password,
          full_name: formData.full_name.trim(),
          phone_number: formData.phone_number.trim(),
          age: Number(formData.age),
        })

        setMode('login')
        setFormData({
          username: registeredUsername,
          password: '',
          full_name: '',
          phone_number: '',
          age: '',
        })
        setMessage(result.message || 'Registration successful. Please sign in.')
        setMessageType('success')
      } else {
        const result = await loginUser({
          username: formData.username.trim(),
          password: formData.password,
        })

        if (!result.access_token || !result.role) {
          throw new Error('Invalid login response from server')
        }

        onLogin(result)
      }
    } catch (error) {
      setMessage(error.message || 'Something went wrong')
      setMessageType('error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-topbar-controls">
        <ThemeSwitcher />
      </div>
      <section className="auth-card">
        <div className="auth-brand">
          <div className="auth-logo-plate">
            <BrandLogo className="auth-logo-img" />
          </div>
          <span className="auth-product-label">Camera Control &middot; Operations Console</span>
        </div>
        <div className="auth-header">
          <h1>{isRegister ? 'Create Account' : 'Welcome Back'}</h1>

          <p>
            {isRegister
              ? 'Enter your details to request an operator account.'
              : 'Sign in to access the Camera Control operations console.'}
          </p>
        </div>

        <div className="auth-tabs">
          <button
            type="button"
            className={!isRegister ? 'active' : ''}
            onClick={() => switchMode('login')}
          >
            Login
          </button>

          <button
            type="button"
            className={isRegister ? 'active' : ''}
            onClick={() => switchMode('register')}
          >
            Register
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {isRegister && (
            <>
              <FormInput
                label="Full Name"
                name="full_name"
                value={formData.full_name}
                onChange={handleChange}
                placeholder="Enter your full name"
                minLength={2}
                maxLength={150}
                autoComplete="name"
              />

              <FormInput
                label="Phone Number"
                name="phone_number"
                type="tel"
                value={formData.phone_number}
                onChange={handleChange}
                placeholder="Enter your phone number"
                minLength={10}
                maxLength={15}
                autoComplete="tel"
              />

              <FormInput
                label="Age"
                name="age"
                type="number"
                value={formData.age}
                onChange={handleChange}
                placeholder="Enter your age"
                min={18}
                max={120}
              />
            </>
          )}

          <FormInput
            label="Username"
            name="username"
            value={formData.username}
            onChange={handleChange}
            placeholder="Enter your username"
            minLength={isRegister ? 3 : undefined}
            maxLength={isRegister ? 100 : undefined}
            autoComplete="username"
          />

          <FormInput
            label="Password"
            name="password"
            type="password"
            value={formData.password}
            onChange={handleChange}
            placeholder="Enter your password"
            minLength={isRegister ? 4 : undefined}
            autoComplete={isRegister ? 'new-password' : 'current-password'}
          />

          <AuthMessage message={message} type={messageType} />

          <button
            type="submit"
            className="submit-button"
            disabled={loading}
          >
            {loading
              ? 'Please wait...'
              : isRegister
                ? 'Create Account'
                : 'Sign In'}
          </button>
        </form>

        <p className="auth-footer">
          {isRegister
            ? 'Already have an account?'
            : "Don't have an account?"}

          <button
            type="button"
            onClick={() => switchMode(isRegister ? 'login' : 'register')}
          >
            {isRegister ? 'Login' : 'Register'}
          </button>
        </p>
      </section>
    </main>
  )
}

export default AuthPage
