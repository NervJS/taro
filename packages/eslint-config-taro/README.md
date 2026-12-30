# eslint-config-taro

Taro ESLint config，只有当 ESLint 规则全部都通过时，Taro 小程序端才可能正常运行。

## 安装/设置

使用 Node.js `^20.19.0 || ^22.13.0 || >=24` 和 ESLint `^8.57.0`。TypeScript 项目需使用 `>=4.8.4 <6.1.0`。如果项目直接安装了 `@typescript-eslint/parser` 或 `@typescript-eslint/eslint-plugin`，请同步升级到 `^8.58.0`。

通过 NPM 安装：

```bash
$ npm install "eslint@^8.57.0" "@babel/eslint-parser@^7.24.1" eslint-config-taro eslint-plugin-taro "eslint-plugin-react@^7.33.2" "eslint-plugin-react-hooks@^4.4.0" eslint-plugin-import --save-dev
```

在 `.eslintrc` 中设置：

```json
{
  "extends": [
    "taro"
  ]
}
```

或者使用 `taro-cli` 创建模板自动设置。

## 规则

插件包含了四个方面的规则：

1. 自定义规则 (via [eslint-plugin-taro](https://github.com/NervJS/taro/tree/master/packages/eslint-plugin-taro))
2. 变量定义规则
3. import 规则 (via [eslint-plugin-import](https://www.npmjs.com/package/eslint-plugin-import))
4. JSX 规则 (via [eslint-plugin-react](https://www.npmjs.com/package/eslint-plugin-react))
