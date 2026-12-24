use std::{
  collections::HashMap,
  path::{Path, PathBuf},
};

use console::style;
use napi::threadsafe_function::ThreadsafeFunction;
use napi_derive::napi;
use tokio::process::Command;

use crate::{
  constants::{CSSType, CompilerType, FrameworkType, NpmType, PeriodType, FILE_FILTER},
  creator::{CreateOptions, Creator},
  rn::edit::change_default_name_in_template,
  utils::{get_all_files_in_folder, init_git, install_with_program, package_manager_program},
};

// pnpm 10.0 reads overrides from package.json. Newer pnpm versions require
// workspace settings, but a nested workspace would shadow the parent's policy.
async fn use_pnpm_workspace(
  project_path: &Path,
  auto_install: bool,
  pnpm: &Path,
) -> anyhow::Result<bool> {
  let project_path = std::env::current_dir()?.join(project_path);
  // The project may not exist yet. Resolve links before checking workspace ownership.
  let existing_dir = project_path
    .ancestors()
    .find(|dir| dir.is_dir())
    .ok_or_else(|| anyhow::anyhow!("找不到项目的父目录: {}", project_path.display()))?;
  let real_dir = existing_dir.canonicalize()?;
  if real_dir
    .ancestors()
    .any(|dir| dir.join("pnpm-workspace.yaml").is_file())
  {
    return Ok(false);
  }
  // In-place init replaces package.json with a manifest without packageManager.
  // Corepack will then select the version from the parent during install.
  let probe_dir = if existing_dir == project_path && existing_dir.join("package.json").is_file() {
    real_dir.parent().unwrap_or(&real_dir)
  } else {
    existing_dir
  };
  match probe_pnpm_version(probe_dir, pnpm).await {
    Err(error) if !auto_install => {
      eprintln!("无法检测 pnpm 版本，保留 package.json 中的 pnpm 10 配置: {error}");
      Ok(false)
    }
    result => result,
  }
}

async fn probe_pnpm_version(dir: &Path, pnpm: &Path) -> anyhow::Result<bool> {
  let output = match Command::new(pnpm)
    // The probe may run outside the project. Never pin a version in the parent manifest.
    .env("COREPACK_ENABLE_AUTO_PIN", "0")
    .current_dir(dir)
    .arg("--version")
    .output()
    .await
  {
    Ok(output) => output,
    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
      eprintln!("未找到 pnpm，保留 package.json 中的 pnpm 10 配置");
      return Ok(false);
    }
    Err(error) => return Err(error.into()),
  };
  anyhow::ensure!(
    output.status.success(),
    "pnpm --version 失败: {} {}",
    output.status,
    String::from_utf8_lossy(&output.stderr).trim()
  );
  pnpm_uses_workspace_settings(std::str::from_utf8(&output.stdout)?.trim())
}

fn pnpm_uses_workspace_settings(version: &str) -> anyhow::Result<bool> {
  let (major, _) = version
    .split_once('.')
    .ok_or_else(|| anyhow::anyhow!("无效的 pnpm 版本: {version}"))?;
  Ok(major.parse::<u32>()? >= 11)
}

#[derive(Debug)]
#[napi(object)]
pub struct Project {
  pub project_root: String,
  pub project_name: String,
  pub npm: NpmType,
  pub description: Option<String>,
  pub typescript: Option<bool>,
  pub build_es5: Option<bool>,
  pub template: String,
  pub css: CSSType,
  pub auto_install: Option<bool>,
  pub framework: FrameworkType,
  pub template_root: String,
  pub version: String,
  pub date: Option<String>,
  pub compiler: Option<CompilerType>,
  pub period: PeriodType,
  pub platforms: Option<Vec<String>>,
}

impl Project {
  pub fn new(
    project_root: String,
    project_name: String,
    npm: NpmType,
    description: Option<String>,
    typescript: Option<bool>,
    build_es5: Option<bool>,
    template: String,
    css: CSSType,
    framework: FrameworkType,
    auto_install: Option<bool>,
    template_root: String,
    version: String,
    date: Option<String>,
    compiler: Option<CompilerType>,
    period: PeriodType,
    platforms: Option<Vec<String>>,
  ) -> Self {
    Project {
      project_root,
      project_name,
      npm,
      description,
      typescript,
      build_es5,
      template,
      css,
      auto_install,
      framework,
      template_root,
      version,
      date,
      compiler,
      period,
      platforms,
    }
  }

  fn call_success(&self) {
    println!(
      "{}",
      style(format!(
        "创建项目 {} 成功！",
        style(self.project_name.as_str()).green().bold()
      ))
      .green()
    );
    println!(
      "{}",
      style(format!(
        "请进入项目目录 {} 开始工作吧！😝",
        style(self.project_name.as_str()).green().bold()
      ))
      .green()
    );
  }

  pub async fn create(
    &self,
    js_handlers: HashMap<String, ThreadsafeFunction<CreateOptions>>,
  ) -> anyhow::Result<()> {
    let project_path = PathBuf::from(&self.project_root).join(&self.project_name);
    let project_path_str = project_path.to_string_lossy().to_string();
    let creator = Creator::new(self.template_root.clone(), project_path_str.clone());
    let template_path = creator.get_template_path(&[&self.template]);
    let filter = &FILE_FILTER;
    let all_files = get_all_files_in_folder(template_path.clone(), filter, None)?;
    let auto_install = self.auto_install.unwrap_or(true);
    // Resolve relative PATH entries before init_git changes the working directory.
    let program = package_manager_program(&self.npm)?;
    let pnpm_workspace = self.template == "default"
      && self.npm == NpmType::Pnpm
      && use_pnpm_workspace(&project_path, auto_install, &program).await?;
    let mut create_options = CreateOptions {
      css: Some(self.css.clone()),
      css_ext: None,
      framework: Some(self.framework.clone()),
      description: self.description.clone(),
      project_name: self.project_name.clone(),
      version: Some(self.version.clone()),
      date: self.date.clone(),
      typescript: self.typescript.clone(),
      build_es5: self.build_es5.clone(),
      template: self.template.clone(),
      page_name: Some("index".to_string()),
      compiler: self.compiler.clone(),
      set_page_name: None,
      set_sub_pkg_page_name: None,
      sub_pkg: None,
      page_dir: None,
      change_ext: None,
      is_custom_template: None,
      plugin_type: None,
      platforms: self.platforms.clone(),
      pnpm_workspace: Some(pnpm_workspace),
    };
    let all_files = all_files
      .iter()
      .filter_map(|f| f.to_str())
      .collect::<Vec<_>>();
    println!();
    println!(
      "{} {}",
      style("✔").green(),
      format!(
        "{}{}",
        style("创建项目: ").color256(238),
        style(self.project_name.as_str()).color256(238).bold()
      )
    );
    creator
      .create_files(
        all_files.as_slice(),
        template_path.as_str(),
        &mut create_options,
        &js_handlers,
      )
      .await?;
    // 当选择 rn 模板时，替换默认项目名
    if self.template.eq("react-native") {
      change_default_name_in_template(
        &self.project_name,
        template_path.as_str(),
        project_path_str.as_str(),
      )
      .await?;
    }
    println!();
    init_git(&self.project_name, project_path_str.as_str())?;
    if auto_install {
      install_with_program(&program, project_path_str.as_str(), || self.call_success()).await?;
    } else {
      self.call_success();
    }
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::constants::HANDLEBARS;
  use serde_json::{json, Value};

  #[test]
  fn default_template_keeps_legacy_overrides_only_for_older_pnpm() {
    let template = include_str!("../../../packages/taro-cli/templates/default/package.json.tmpl");
    for (version, modern) in [("10.0.0", false), ("11.1.1", true), ("12.30.1", true)] {
      let workspace = pnpm_uses_workspace_settings(version).unwrap();
      assert_eq!(workspace, modern);
      let data = json!({
        "projectName": "demo", "description": "", "template": "default", "version": "4.4.0",
        "pnpmWorkspace": workspace, "framework": "React", "compiler": "Webpack5",
        "platforms": ["h5", "weapp"], "typescript": true, "css": "None"
      });
      let rendered = HANDLEBARS.render_template(template, &data).unwrap();
      let manifest: Value = serde_json::from_str(&rendered).unwrap();
      assert_eq!(manifest["overrides"]["flat-cache@^6.1.13"], "6.1.13");
      if modern {
        assert!(manifest.get("pnpm").is_none());
      } else {
        assert_eq!(manifest["pnpm"]["overrides"], manifest["overrides"]);
      }
    }
  }
}
