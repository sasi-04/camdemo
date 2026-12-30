import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'

function FormInput({
  label,
  type = 'text',
  name,
  value,
  onChange,
  placeholder,
  required = true,
  minLength,
  maxLength,
  min,
  max,
  autoComplete,
  allowPasswordToggle = false,
}) {
  const [showPassword, setShowPassword] = useState(false)
  const isPasswordField = type === 'password' && allowPasswordToggle
  const inputType = isPasswordField ? (showPassword ? 'text' : 'password') : type

  return (
    <div className="form-group">
      <label htmlFor={name}>{label}</label>

      {isPasswordField ? (
        <div className="form-input-password-wrap">
          <input
            id={name}
            name={name}
            type={inputType}
            value={value}
            onChange={onChange}
            placeholder={placeholder}
            required={required}
            minLength={minLength}
            maxLength={maxLength}
            min={min}
            max={max}
            autoComplete={autoComplete}
            className="has-password-toggle"
          />
          <button
            type="button"
            className="password-toggle-btn"
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
            title={showPassword ? 'Hide password' : 'Show password'}
            onClick={() => setShowPassword((prev) => !prev)}
          >
            {showPassword ? <EyeOff size={16} strokeWidth={1.75} aria-hidden="true" /> : <Eye size={16} strokeWidth={1.75} aria-hidden="true" />}
          </button>
        </div>
      ) : (
        <input
          id={name}
          name={name}
          type={inputType}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          required={required}
          minLength={minLength}
          maxLength={maxLength}
          min={min}
          max={max}
          autoComplete={autoComplete}
        />
      )}
    </div>
  )
}

export default FormInput
