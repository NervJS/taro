const config = require('../../.eslintrc.js')

module.exports = {
  ...config,
  rules: {
    ...config.rules,
    'no-empty': 0,
    'react/display-name': 0,
    '@typescript-eslint/no-empty-object-type': 0,
    '@typescript-eslint/no-unsafe-function-type': 0,
    '@typescript-eslint/no-wrapper-object-types': 0,
  }
}
