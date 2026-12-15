# C-Relations 利用者マニュアル

C-Relations は、EPC（設計・調達・施工）工程のタスクと依存関係を、**依存関係グラフ・ガントチャート・タスク一覧**の 3 つの見方で作成・更新する工程管理ツールです。
このマニュアルは、工程表を作成・更新する方（工程担当・各部署の担当者）向けです。

![プロジェクト概要](images/overview.png)

## 目次

| 章 | 内容 |
|---|---|
| [1. はじめに・画面の見方](01-getting-started.md) | 画面構成、初回起動、保存のしくみ、画面の配色 |
| [2. プロジェクトの作成と設定](02-projects.md) | 新規作成・切替・複製、稼働曜日・祝日、基準日、WBS 名称 |
| [3. タスクの登録と編集](03-tasks.md) | タスクの追加、詳細パネル、進捗・ステータス、一覧での一括編集 |
| [4. 依存関係をつなぐ](04-dependencies.md) | グラフでの依存関係のつなぎ方、依存タイプ（FS/SS/FF/SF）とラグ |
| [5. 日程計算とクリティカルパス](05-schedule.md) | 自動日程計算、余裕日数、実績、基準日、ベースライン |
| [6. 画面の使い分けと絞り込み](06-views.md) | 概要・グラフ・ガント・一覧、絞り込み、保存した表示、検索 |
| [7. データの取り込み・書き出し](07-import-export.md) | JSON バックアップ、CSV（Excel）、MS Project XML |
| [8. ショートカット・よくある質問](08-shortcuts-faq.md) | キー操作一覧、FAQ、困ったとき |

## まず読むところ

1. [画面の見方](01-getting-started.md) で全体をつかむ
2. [プロジェクト設定](02-projects.md#プロジェクト設定) で稼働曜日・祝日・基準日を確認する
3. [タスクの追加](03-tasks.md) と [依存関係](04-dependencies.md) で工程を組む
4. [日程計算](05-schedule.md) で完了日とクリティカルパスを確認する

## 2 つの版について

| | ローカル版（GitHub Pages） | サーバー版（Azure） |
|---|---|---|
| データの保存先 | 使っているブラウザの中（IndexedDB） | サーバーのデータベース |
| 複数人での共有 | できない（JSON / CSV でやり取り） | できる（プロジェクトごとにメンバー・権限を設定） |
| ログイン | 不要 | 組織アカウント（Microsoft Entra ID） |

画面と操作はどちらも同じです。サーバー版だけの機能は本文中に **（サーバー版）** と記載しています。
どちらの版を使うか・URL・問い合わせ先は、運用担当者の案内に従ってください。

> デモ版（ローカル版）には「千葉プラント 増設プロジェクト」のサンプルデータが入っています。本マニュアルの画面はこのサンプルで撮影しています。

## 関連ドキュメント

- [CSV（Excel）取込フォーマット](../csv-import.md) — CSV の列定義と注意点
- [運用ランブック](../operations-runbook.md) — バックアップ・復元・障害対応（運用担当者向け）
- [機密データの保護](../data-protection.md) — 実データの扱い、漏えい対策のしくみ（開発・運用担当者向け）

---

<details>
<summary>保守担当者向け: スクリーンショットの更新方法</summary>

画面写真は GitHub Actions の **Manual screenshots** ワークフロー（`.github/workflows/manual-screenshots.yml`）で、デモデータから自動撮影しています。UI を変更したら撮り直してください。

```sh
gh workflow run manual-screenshots.yml --ref main
gh run list --workflow manual-screenshots.yml --limit 1      # 実行 ID を確認
rm docs/manual/images/*.png                                    # gh は既存ファイルを上書きしないため先に削除
gh run download <実行ID> -n manual-images -D docs/manual/images
```

撮影内容は `epc-task-graph/app/tests/manual/screens.spec.ts` で定義しています（Playwright・1440×900・日本語フォント）。

</details>
