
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
}) {
  return (
    <div className="form-group">
      <label htmlFor={name}>{label}</label>

      <input
        id={name}
        name={name}
        type={type}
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
    </div>
  )
}

export default FormInput
