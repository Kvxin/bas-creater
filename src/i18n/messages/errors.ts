const zhCN = {
  directoryPickerUnsupported:
    "当前运行环境不支持选择本地文件夹或文件，请使用桌面客户端或支持 File System Access API 的浏览器（HTTPS/localhost）。",
  directoryPermissionRequired: "未获得项目文件夹的读写权限，请重新授权或检查文件夹权限设置。",
  directoryPermissionRequiredWithTarget:
    "未获得文件夹“{target}”的读写权限，请重新授权或检查文件夹权限设置。",
  mediaPermissionRequired: "未获得媒体文件的读取权限，请重新选择或授权文件。",
  mediaPermissionRequiredWithName: "未获得媒体文件“{name}”的读取权限，请重新选择或授权文件。",
  invalidProjectDirectory: "无效的项目路径或父目录不存在，请检查项目所在文件夹。",
  invalidProjectDirectoryWithTarget: "无效的项目路径或父目录不存在：{target}",
  invalidProjectFileName: "项目文件名不合法（不能包含特殊路径字符，且必须以小写 .basproj 结尾）。",
  invalidProjectFileNameWithName:
    "项目名称或文件名“{name}”不合法（不能包含特殊路径字符，且文件后缀需为小写 .basproj）。",
  invalidProjectId: "项目 ID 格式无效，无法安全访问项目附属目录。",
  invalidRecentProjects: "近期项目列表数据格式已损坏，无法读取记录。",
  invalidAssetName: "素材文件名不合法，已拒绝读写操作。",
  invalidBackupName: "备份文件名不合法，已拒绝读取。",
  projectNotFound: "找不到该项目记录或项目文件，可能已被移除。",
  projectFileNotFound: "找不到项目文件，可能已被移动、重命名或删除。",
  projectFileNotFoundWithTarget: "找不到项目文件（{target}），可能已被移动、重命名或删除。",
  projectFileMissingInFolder: "所选文件夹中未找到匹配的 .basproj 项目文件，请确认选择了正确的项目目录。",
  projectFileMissingInNamedFolder:
    "文件夹“{folder}”中未找到匹配的 .basproj 项目文件，请确认选择了正确的项目目录。",
  projectFileAmbiguous: "所选文件夹中存在多个匹配的项目文件（{count} 个），无法唯一确定要打开的项目。",
  projectAlreadyExists: "目标文件夹中已存在同名项目文件或附属目录，请更换名称或目录。",
  projectAlreadyExistsWithName: "目标文件夹中已存在同名项目“{name}”，请更换名称或目录。",
  projectIdAlreadyExists: "已有项目使用相同的 ID。请使用“导入 .basproj”创建副本。",
  projectIdMismatch: "磁盘上的项目文件与当前记录不是同一个项目（ID 不匹配）。",
  projectModifiedExternally: "项目文件已被外部程序修改，请返回项目列表重新打开。",
  projectNotOpen: "当前项目尚未打开或会话已失效，请返回项目列表重新打开。",
  symlinkNotAllowed: "出于安全限制，不允许读写符号链接指向的项目、备份或素材文件。",
  supportDirectoryConflict:
    "项目附属目录存在冲突文件，为保护已有素材已停止操作，请检查项目目录下的隐藏附属文件夹。",
  backupsUnavailable: "当前无法访问历史备份，请检查项目目录和文件权限。",
  assetAlreadyExists: "目标素材文件已存在，为避免覆盖原有素材已取消写入。",
  assetNotFound: "找不到所需的项目素材文件，可能已被移动或删除。",
  audioOffline: "音频素材不可用或文件已丢失，请重新链接后重试。",
  audioOfflineWithName: "音频素材不可用或文件已丢失：{name}，请重新链接后重试。",
  unsupportedAudioFile: "不支持该音频文件格式（支持 mp3、wav、ogg、flac、m4a、aac、opus）。",
  audioFileTooLarge: "音频文件超过大小限制（最大支持 512 MB）。",
  storageQuotaExceeded: "磁盘或浏览器存储空间不足，请释放空间后重试。",
  storageDatabaseBlocked: "浏览器工作区数据库正被其他页面占用，请关闭其他标签页后重试。",
  projectJsonParseFailed: "项目文件格式已损坏（JSON 解析失败），请检查文件或从历史备份恢复。",
  unsupportedProjectVersion: "不支持的项目版本（当前最高支持 v{maxVersion}），请升级软件后打开。",
  unsupportedProjectVersionWithFile:
    "不支持的项目版本（文件版本 v{version}，当前最高支持 v{maxVersion}），请升级软件后打开。",
  invalidProjectSchema: "项目数据结构不合法，无法加载。",
  invalidProjectSchemaWithReason: "项目数据结构校验失败：{reason}",
  unknownError: "操作失败，请重试。",
  unknownErrorWithReason: "操作失败：{reason}"
};

const en: typeof zhCN = {
  directoryPickerUnsupported:
    "This environment cannot select local folders or files. Use the desktop app or a browser that supports the File System Access API (HTTPS/localhost).",
  directoryPermissionRequired:
    "Read/write permission for the project folder was denied. Grant access or check folder permissions.",
  directoryPermissionRequiredWithTarget:
    'Read/write permission for folder "{target}" was denied. Grant access or check folder permissions.',
  mediaPermissionRequired: "Read permission for the media file was denied. Reselect or authorize the file.",
  mediaPermissionRequiredWithName:
    'Read permission for media file "{name}" was denied. Reselect or authorize the file.',
  invalidProjectDirectory: "Invalid project path or missing parent folder. Check the project location.",
  invalidProjectDirectoryWithTarget: "Invalid project path or missing parent folder: {target}",
  invalidProjectFileName:
    "Invalid project file name (cannot contain path characters and must end with lowercase .basproj).",
  invalidProjectFileNameWithName:
    'Invalid project or file name "{name}" (cannot contain path characters and must use lowercase .basproj).',
  invalidProjectId: "Invalid project ID format.",
  invalidRecentProjects: "Recent projects data is corrupted and could not be read.",
  invalidAssetName: "Invalid asset file name.",
  invalidBackupName: "Invalid backup file name.",
  projectNotFound: "Project record or file not found. It may have been removed.",
  projectFileNotFound: "Project file not found. It may have been moved, renamed, or deleted.",
  projectFileNotFoundWithTarget:
    "Project file not found ({target}). It may have been moved, renamed, or deleted.",
  projectFileMissingInFolder:
    "No matching .basproj file was found in the selected folder. Check that you chose the right folder.",
  projectFileMissingInNamedFolder:
    'No matching .basproj file was found in folder "{folder}". Check that you chose the right folder.',
  projectFileAmbiguous:
    "Multiple matching project files ({count}) were found in the selected folder.",
  projectAlreadyExists:
    "A project file or support folder with the same name already exists in the destination.",
  projectAlreadyExistsWithName:
    'A project named "{name}" already exists in the destination folder.',
  projectIdAlreadyExists: "Another project uses this ID. Use Import .basproj to create a copy.",
  projectIdMismatch: "The project file on disk belongs to a different project (ID mismatch).",
  projectModifiedExternally: "Project changed externally. Return to the project list and reopen it.",
  projectNotOpen: "The project is not open or its session expired. Reopen it from the project list.",
  symlinkNotAllowed: "Symbolic links are not allowed for project, backup, or asset files.",
  supportDirectoryConflict:
    "Conflicting files were found in the project support folder. Operation stopped to protect existing assets.",
  backupsUnavailable: "Backups are unavailable. Check the project folder and file permissions.",
  assetAlreadyExists: "The target asset file already exists and will not be overwritten.",
  assetNotFound: "Required project asset file was not found.",
  audioOffline: "Audio media is unavailable or missing. Relink it and try again.",
  audioOfflineWithName: "Audio media is unavailable or missing: {name}. Relink it and try again.",
  unsupportedAudioFile: "Unsupported audio format (supported: mp3, wav, ogg, flac, m4a, aac, opus).",
  audioFileTooLarge: "Audio file exceeds the 512 MB size limit.",
  storageQuotaExceeded: "Insufficient disk or browser storage space. Free space and retry.",
  storageDatabaseBlocked: "The browser workspace database is locked by another page. Close other tabs and retry.",
  projectJsonParseFailed:
    "The project file is corrupted (invalid JSON). Check the file or restore from a backup.",
  unsupportedProjectVersion:
    "Unsupported project version (maximum supported is v{maxVersion}). Update the app to open it.",
  unsupportedProjectVersionWithFile:
    "Unsupported project version (file is v{version}; maximum supported is v{maxVersion}). Update the app to open it.",
  invalidProjectSchema: "Invalid project data structure.",
  invalidProjectSchemaWithReason: "Project data validation failed: {reason}",
  unknownError: "Operation failed. Please try again.",
  unknownErrorWithReason: "Operation failed: {reason}"
};

const ja: typeof zhCN = {
  directoryPickerUnsupported:
    "現在の環境ではローカルフォルダーやファイルを選択できません。デスクトップ版、または File System Access API 対応ブラウザー（HTTPS/localhost）をご使用ください。",
  directoryPermissionRequired:
    "プロジェクトフォルダーの読み書き権限がありません。権限を許可するかフォルダー設定を確認してください。",
  directoryPermissionRequiredWithTarget:
    "フォルダー「{target}」の読み書き権限がありません。権限を許可するか設定を確認してください。",
  mediaPermissionRequired: "メディアファイルの読み取り権限がありません。ファイルを再選択してください。",
  mediaPermissionRequiredWithName:
    "メディアファイル「{name}」の読み取り権限がありません。ファイルを再選択してください。",
  invalidProjectDirectory: "プロジェクトパスが無効か、親フォルダーが存在しません。",
  invalidProjectDirectoryWithTarget: "プロジェクトパスが無効か、親フォルダーが存在しません: {target}",
  invalidProjectFileName:
    "プロジェクトファイル名が不正です（特殊文字を含めず、小文字の .basproj で終わる必要があります）。",
  invalidProjectFileNameWithName:
    "プロジェクト名またはファイル名「{name}」が不正です（特殊文字を含めず、小文字の .basproj を使用してください）。",
  invalidProjectId: "プロジェクト ID の形式が無効です。",
  invalidRecentProjects: "最近のプロジェクト一覧データが破損しています。",
  invalidAssetName: "素材ファイル名が不正です。",
  invalidBackupName: "バックアップファイル名が不正です。",
  projectNotFound: "プロジェクト記録またはファイルが見つかりません。",
  projectFileNotFound: "プロジェクトファイルが見つかりません。移動、名前変更、または削除された可能性があります。",
  projectFileNotFoundWithTarget:
    "プロジェクトファイルが見つかりません（{target}）。移動、名前変更、または削除された可能性があります。",
  projectFileMissingInFolder:
    "選択したフォルダー内に一致する .basproj ファイルが見つかりません。正しいフォルダーか確認してください。",
  projectFileMissingInNamedFolder:
    "フォルダー「{folder}」内に一致する .basproj ファイルが見つかりません。",
  projectFileAmbiguous:
    "選択したフォルダー内に一致するプロジェクトファイルが複数（{count} 件）あります。",
  projectAlreadyExists: "保存先に同名のプロジェクトファイルまたは関連フォルダーが既に存在します。",
  projectAlreadyExistsWithName: "保存先に同名のプロジェクト「{name}」が既に存在します。",
  projectIdAlreadyExists: "同じ ID のプロジェクトが存在します。.basproj をインポートしてコピーを作成してください。",
  projectIdMismatch: "ディスク上のプロジェクトファイルは別のプロジェクトです（ID 不一致）。",
  projectModifiedExternally: "プロジェクトが外部で変更されました。一覧から開き直してください。",
  projectNotOpen: "プロジェクトが開かれていないかセッションが無効です。一覧から開き直してください。",
  symlinkNotAllowed: "セキュリティ上、シンボリックリンクのプロジェクト・バックアップ・素材は使用できません。",
  supportDirectoryConflict:
    "プロジェクト関連フォルダー内に競合するファイルがあるため、既存素材を保護するため処理を中止しました。",
  backupsUnavailable: "バックアップにアクセスできません。フォルダーと権限を確認してください。",
  assetAlreadyExists: "同名の素材ファイルが既に存在するため、上書きを中止しました。",
  assetNotFound: "必要な素材ファイルが見つかりません。",
  audioOffline: "音声素材を開けないかファイルが見つかりません。再リンクしてから再試行してください。",
  audioOfflineWithName: "音声素材を開けないかファイルが見つかりません: {name}。再リンクしてから再試行してください。",
  unsupportedAudioFile: "未対応の音声形式です（対応形式: mp3, wav, ogg, flac, m4a, aac, opus）。",
  audioFileTooLarge: "音声ファイルが上限（512 MB）を超えています。",
  storageQuotaExceeded: "空き容量が不足しています。容量を確保して再試行してください。",
  storageDatabaseBlocked: "ブラウザーワークスペースのデータベースが別のページでロックされています。他のタブを閉じて再試行してください。",
  projectJsonParseFailed:
    "プロジェクトファイルが破損しています（JSON 解析失敗）。バックアップからの復元をお試しください。",
  unsupportedProjectVersion:
    "未対応のプロジェクトバージョンです（対応上限: v{maxVersion}）。アプリを更新してください。",
  unsupportedProjectVersionWithFile:
    "未対応のプロジェクトバージョンです（ファイル: v{version}、対応上限: v{maxVersion}）。アプリを更新してください。",
  invalidProjectSchema: "プロジェクトデータの構造が不正です。",
  invalidProjectSchemaWithReason: "プロジェクトデータの検証に失敗しました: {reason}",
  unknownError: "操作に失敗しました。再試行してください。",
  unknownErrorWithReason: "操作に失敗しました: {reason}"
};

export default { "zh-CN": zhCN, en, ja };
