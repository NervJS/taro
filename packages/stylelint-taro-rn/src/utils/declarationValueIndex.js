/**
 * Get the index of a declaration's value.
 * Inlined from stylelint's internal utility to remain compatible with stylelint >= 16.11.
 */
export function declarationValueIndex (decl) {
  const raws = decl.raws

  return [
    raws.prop && raws.prop.prefix,
    (raws.prop && raws.prop.raw) || decl.prop,
    raws.prop && raws.prop.suffix,
    raws.between || ':',
    raws.value && raws.value.prefix,
  ].reduce((count, str) => {
    if (str) {
      return count + str.length
    }

    return count
  }, 0)
}
