const config = require('../../.eslintrc.js')

module.exports = {
  ...config,
  rules: {
    ...config.rules,
    'no-use-before-define': 0,
    '@typescript-eslint/no-unsafe-function-type': 0,
    '@typescript-eslint/no-wrapper-object-types': 0,
  }
}
