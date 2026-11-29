# foxden.rb — RETIRED. Do not publish this formula, and remove it from the tap.
#
# ⚠️  This path is the one distribution route that still requires a GitHub
# token on the operator's machine (`HOMEBREW_GITHUB_API_TOKEN`), and GitHub
# cannot grant release assets without granting the repository: that token can
# `git clone` the entire private monorepo. Every other route — install.sh and
# `foxden self-update` — now goes through admin.codefox.ai's gated download
# route with a credential of ours (an install code or the `foxden login`
# token), and no GitHub credential at all.
#
# Leaving a working `brew install` in place would leave the exact hole the
# rest of that work closed, so this file is kept ONLY as the record of what
# the tap used to carry. Two actions live outside this repository and are not
# done by editing this file:
#
#   1. delete Formula/foxden.rb from Codefox-Technologies/homebrew-tap;
#   2. revoke any HOMEBREW_GITHUB_API_TOKEN that was handed out for it.
#
# To bring Homebrew back, the download strategy below must be repointed at
# ${ORIGIN}/api/cli/download/:asset with the install-code header — a formula
# change, not a token change.
#
# --- historical content follows ---------------------------------------------
#
#   brew install codefox-technologies/tap/foxden
#
# This file is the SOURCE of that formula; it lives here so it is reviewed with
# the CLI it installs. `scripts/bump-formula.sh` renders it for a release (real
# version + real digests) and is what the tap repo receives.
#
# PRIVATE DISTRIBUTION. Both the tap and foxden itself are private repos, so
# Homebrew needs a GitHub token with read access before either can be reached:
#
#   export HOMEBREW_GITHUB_API_TOKEN=$(gh auth token)
#   brew tap codefox-technologies/tap
#   brew install foxden
#
# Without it, `brew tap` fails at the git clone with "Repository not found" —
# GitHub's 404 for a private repo you are not authenticated against. That is
# the intended behaviour for everyone outside the org.
require "download_strategy"

# Fetches a release asset from a PRIVATE repository. Homebrew's default
# strategy hits the browser download URL anonymously, which 404s for private
# assets; this resolves the asset's API id with the token and asks for the
# octet-stream representation, the same two-step the shell installer does.
class GitHubPrivateReleaseDownloadStrategy < CurlDownloadStrategy
  require "utils/github"

  def initialize(url, name, version, **meta)
    super
    parsed = url.match(%r{https://github.com/(?<owner>[^/]+)/(?<repo>[^/]+)/releases/download/(?<tag>[^/]+)/(?<file>[^/]+)})
    odie "#{url} is not a GitHub release asset URL" if parsed.nil?
    @owner = parsed[:owner]
    @repo = parsed[:repo]
    @tag = parsed[:tag]
    @filename = parsed[:file]
  end

  def token
    @token ||= ENV["HOMEBREW_GITHUB_API_TOKEN"].presence ||
               odie("HOMEBREW_GITHUB_API_TOKEN is required to install foxden from the private tap. " \
                    "Set it with: export HOMEBREW_GITHUB_API_TOKEN=$(gh auth token)")
  end

  def asset_id
    @asset_id ||= begin
      release = GitHub::API.open_rest(
        "#{GitHub::API_URL}/repos/#{@owner}/#{@repo}/releases/tags/#{@tag}",
      )
      asset = release["assets"].find { |a| a["name"] == @filename }
      odie "#{@filename} is not published on #{@tag}" if asset.nil?
      asset["id"]
    end
  end

  private

  def _fetch(url:, resolved_url:, timeout:)
    curl_download(
      "#{GitHub::API_URL}/repos/#{@owner}/#{@repo}/releases/assets/#{asset_id}",
      "--header", "Accept: application/octet-stream",
      "--header", "Authorization: Bearer #{token}",
      to: temporary_path,
      timeout: timeout,
    )
  end
end

class Foxden < Formula
  desc "Install, configure and operate the Codefox suite"
  homepage "https://codefox.ai"
  version "0.0.0-PLACEHOLDER"
  license :cannot_represent # closed source, distributed to licensed operators

  on_macos do
    on_arm do
      url "https://github.com/Codefox-Technologies/foxden/releases/download/foxden-v#{version}/foxden-darwin-arm64",
          using: GitHubPrivateReleaseDownloadStrategy
      sha256 "DARWIN_ARM64_SHA256"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Codefox-Technologies/foxden/releases/download/foxden-v#{version}/foxden-linux-arm64",
          using: GitHubPrivateReleaseDownloadStrategy
      sha256 "LINUX_ARM64_SHA256"
    end
    on_intel do
      url "https://github.com/Codefox-Technologies/foxden/releases/download/foxden-v#{version}/foxden-linux-x64",
          using: GitHubPrivateReleaseDownloadStrategy
      sha256 "LINUX_X64_SHA256"
    end
  end

  def install
    # The release asset is the bare binary, named for its platform; Homebrew
    # stages it under that name, so rename on the way into the prefix.
    bin.install Dir["foxden-*"].first => "foxden"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/foxden --version")
  end
end
