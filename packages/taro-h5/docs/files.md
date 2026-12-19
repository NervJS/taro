# H5 file system

`getFileSystemManager()` returns a singleton with all methods in Taro's current
`FileSystemManager` interface, including synchronous operations, descriptors,
ZIP extraction/entry reads and Brotli (`br`) reads. It manages a virtual sandbox,
not arbitrary operating-system files.

```ts
const fs = Taro.getFileSystemManager()
const directory = `${Taro.env.USER_DATA_PATH}/drafts`
fs.mkdirSync(directory, true)
fs.writeFileSync(`${directory}/note.txt`, '你好', 'utf8')
fs.readFile({ filePath: `${directory}/note.txt`, encoding: 'utf8', success: console.log })
```

## Storage and paths

- `Taro.env.USER_DATA_PATH` is `taro-file://usr`. Relative paths resolve under
  that directory; `/usr/...` is also accepted. Other absolute paths and traversal
  outside the sandbox fail. Parent directories must exist before writing files.
- Contents and metadata persist as one versioned `localStorage` snapshot.
  A failed `setItem`, including a quota failure, leaves the previous snapshot
  intact. There is no in-memory fallback that reports false persistence.
- Files are limited to 4 MiB before encoding, including decompressed output.
  Actual available space can be smaller: browser quotas, base64 expansion,
  metadata and other storage use all count. Private browsing or policy settings
  can disable storage. Synchronous operations block the main thread; use this
  implementation for small files. Concurrent writes from different tabs are
  not transactional and may overwrite one another.
- Saved files have a durable data URL with a stable identity in its fragment. Unlike a Blob URL,
  it still works in native image/audio elements after a reload. The URL embeds
  the file's bytes, so it can be large. A saved file's metadata and content are
  also tracked by the file store for listing/deletion. Deleting it prevents
  subsequent file API reads but cannot erase copies of the data URL already
  held by application code or native elements. After writes, all previously
  returned saved URLs still resolve to current content through file APIs until
  deletion. Native media elements use the bytes embedded in that URL snapshot;
  use the latest URL from getSavedFileList or a newly read Blob for updated media.
- User-selected virtual paths can be read by file APIs. A virtual path itself
  is not a browser resource URL. To display an arbitrary virtual file, read its
  bytes and create a Blob URL, or save it and use the returned data URL.
- Saving moves a virtual temporary file or revokes a supplied Blob URL only
  after persistence succeeds. Code-package/HTTP assets and ordinary data URLs
  are borrowed inputs and cannot be removed from their original location.
- Async read/copy/save operations accept same-origin HTTP(S), Blob and data
  URLs. Sync reads of HTTP(S)/Blob URLs use synchronous XHR, where browser policy
  allows it; prefer async reads. External URLs are read-only. Only asynchronous
  HTTP(S)/Blob reads have a 60-second timeout and progress-based size checks.
  Synchronous XHR has no timeout guarantee and checks size after receiving the
  response. Both paths reject file contents larger than 4 MiB.

## Behavior

Callbacks use the existing Taro `success`/`fail`/`complete` convention. The
callback-based manager methods return `void`, except the two Promise APIs
`readCompressedFile` and `readZipEntry`. Sync failures throw. MD5 and SHA-1
are computed locally with browser-compatible libraries, including on non-HTTPS
origins; they are file fingerprints, not authentication mechanisms.

Descriptors are page-session handles. They support read/write permissions,
append flags, independent positions and explicit-position I/O; they survive
renames within the same manager. They do not survive reloads. This is not a
POSIX filesystem: deletion invalidates handles to that path. Access times
are reported as the last modification timestamp; modes are synthetic.

H5 accepts classic ZIP archives with stored or DEFLATE entries. ZIP64, duplicate
names and entries whose decoded lengths disagree with the directory are rejected.
ZIP paths are checked before decompression. Absolute paths, Windows paths and
`..` entries fail; decompressed ZIP/Brotli output is bounded at 4 MiB. ZIP
extraction commits all files together, so failure does not expose a partial tree.
No file content is sent to a document conversion service.

## openDocument

The H5 implementation previews PDF files in a local browser iframe. The browser
must have PDF viewing enabled. Office formats (Word, Excel and PowerPoint) fail
explicitly; no file is uploaded to a third-party viewer. PDF input is checked
for its header and previewed with `application/pdf` MIME type. Sources can be
saved data URLs, virtual paths, Blob URLs or same-origin HTTP(S) URLs.

`showMenu: true` adds a local download action. Browser PDF viewer chrome may also
expose its own controls; `showMenu: false` cannot disable native viewer menus.
Success means the validated PDF was handed to the browser preview, not that the
browser has finished rendering every page. A close button, Escape in the parent
view, navigation or a replacement preview disposes the object URL and restores
background inert state. Keyboard events inside the browser PDF viewer itself
are controlled by that viewer. Closing normally also restores the prior focus.
