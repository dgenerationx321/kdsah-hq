/** Install commands per OS, as written in full-project.md §1.17 (re-verified before each release). */
export type SetupOs = "macos" | "windows" | "linux";

export const INSTALL: Readonly<
  Record<"node" | "git" | "gh" | "tmux" | "sbx", Readonly<Record<SetupOs, string | undefined>>>
> = {
  node: {
    macos: "brew install node",
    windows: "winget install OpenJS.NodeJS.LTS",
    linux:
      "curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs",
  },
  git: {
    macos: "brew install git",
    windows: "winget install --id Git.Git -e",
    linux: "sudo apt install -y git",
  },
  gh: {
    macos: "brew install gh glab   (then: gh auth login, or glab auth login)",
    windows: "winget install --id GitHub.cli   (then: gh auth login)",
    linux: "sudo apt install -y gh   (then: gh auth login)",
  },
  tmux: {
    macos: "brew install tmux",
    windows: undefined,
    linux: "sudo apt install -y tmux",
  },
  sbx: {
    macos:
      "brew trust docker/tap && brew install docker/tap/sbx && sbx login && sbx policy init balanced",
    windows: "winget install -h Docker.sbx && sbx login && sbx policy init balanced",
    linux:
      "curl -fsSL https://get.docker.com | sudo SBX=1 sh && sbx login && sbx policy init balanced",
  },
};
