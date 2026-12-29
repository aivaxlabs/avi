---
name: publish-avi-release
description: Publica uma versão estável do Avi Desktop no GitHub via gh, com o Build desktop releases, as notas do CHANGELOG.md e os arquivos do CI.
---
# Publicar o Avi Desktop

`/publish-avi-release` publica a versão mais recente ainda não publicada. Aceite também uma versão explícita (`X.Y.Z` ou `vX.Y.Z`). A operação dispara o CI e publica **um** release em `aivaxlabs/avi`. Se o usuário pedir uma simulação, faça apenas as consultas e mostre o plano.

## Escolher a versão antes de gastar CI

1. Na raiz do Avi Desktop, confira `gh auth status --hostname github.com` e `gh repo view --json nameWithOwner,defaultBranchRef`. Confirme o repositório e use `repo=aivaxlabs/avi` nos comandos abaixo. Use a branch padrão (`master`) como `ref`, salvo outra branch ou tag de release indicada pelo usuário. Fixe o SHA completo da ref remota com `gh api "repos/$repo/commits/$ref" --jq .sha`.
2. Leia `CHANGELOG.md` e `package.json` **desse SHA** com `git show "$sha:CAMINHO"` ou `gh api -H 'Accept: application/vnd.github.raw+json' "repos/$repo/contents/CAMINHO?ref=$sha"`. Compare com o checkout para identificar preparações ainda locais. Liste todos os releases com `gh api --paginate "repos/$repo/releases?per_page=100" --jq '.[] | [.tag_name, .draft, .prerelease, .html_url]'`. Consulte o último estável com `gh release view -R "$repo" --json tagName,name,body,assets`.
3. Respeite a versão explícita. Sem ela, escolha a maior versão semântica estável com seção `## [X.Y.Z]` ainda não publicada, acima da última estável. Ignore `Canary`, pré-versões e lacunas antigas. Se não houver candidata, informe isso. Se só houver mudanças em `Canary` e o usuário quiser prepará-las, peça a versão em vez de inventar um incremento.
4. Use `vX.Y.Z` como `tag` e título. Se já houver release, inclusive rascunho ou pré-release, mostre o link e pare. Consulte `gh api "repos/$repo/git/matching-refs/tags/$tag"` e considere apenas a ref exata. Se existir, confirme que resolve para o SHA escolhido; nunca mova uma tag. Não trate erro da API como ausência.
5. Exija `package.json.version` igual a `X.Y.Z` e uma única seção não vazia da versão. Se faltar preparação, explique o que precisa chegar ao remoto: versão do pacote, seção datada e novo `## [Canary]` acima dela conforme `AGENTS.md`. Não faça commit ou push sem pedido. Após preparação autorizada, refaça as consultas.
6. Grave em `notes` (caminho temporário UTF-8) apenas o Markdown após o cabeçalho da versão até o próximo `## ` ou fim do arquivo. Preserve subtítulos `###`, listas e links. Não inclua o título, a data, outras versões ou notas geradas. Informe a versão e o SHA escolhidos.

## Executar o Build desktop releases

- Confira [.github/workflows/build-desktop.yml](../../.github/workflows/build-desktop.yml). Registre os IDs existentes com `gh run list -R "$repo" -w build-desktop.yml --event workflow_dispatch --commit "$sha" --json databaseId,status,headBranch,url`. Se já houver uma execução ativa da mesma ref e SHA, acompanhe-a em vez de duplicar o build.
- Caso contrário, execute `gh workflow run build-desktop.yml -R "$repo" --ref "$ref"`. Use o ID da URL retornada como `run`. Sem URL, repita a consulta e identifique o único ID novo da ref. Não escolha uma execução apenas por ser a última.
- Confirme workflow, evento, ref e `headSha` com `gh run view "$run" -R "$repo" --json workflowName,event,headBranch,headSha,status,conclusion,url`. Acompanhe `gh run watch "$run" -R "$repo" --exit-status`. Só avance com `success` no SHA fixado. Em caso de falha, consulte `gh run view "$run" -R "$repo" --log-failed` e reporte o job e o link.

## Conferir e publicar os arquivos

Baixe apenas o pacote consolidado em uma pasta temporária nova e vazia (`assets`), separada de `notes`. `gh run download "$run" -R "$repo" -n avi-release -D "$assets"` já extrai o ZIP. Confira os nomes contra o release estável anterior e o [contrato do atualizador](../../docs/Automatic%20updates.md#release-publishing). O formato atual é de **15 arquivos individuais**:

- Windows: `Avi-windows-{x64,arm64}.exe` e o `.exe.blockmap` de cada instalador.
- macOS: `Avi-macos-{x64,arm64}.dmg` e o `.dmg.blockmap` de cada instalador.
- Linux: `Avi-linux-x86_64.AppImage` e `Avi-linux-arm64.AppImage`.
- Metadados: `builder-debug.yml`, `latest.yml`, `latest-mac.yml`, `latest-linux.yml` e `latest-linux-arm64.yml`.

Exija arquivos regulares não vazios, sem extras, e a versão correta nos `latest*.yml`. Se a distribuição mudar, esclareça a divergência antes de publicar. Não envie o ZIP, `CHANGELOG.md` ou o arquivo de notas como anexo. Não renomeie arquivos nem misture builds.

1. Reconfira conflitos de tag e release após o CI. Crie o rascunho com `gh release create "$tag" -R "$repo" --target "$sha" --title "$tag" --notes-file "$notes" --draft`. Se a tag já existia e foi validada, use `--verify-tag` em vez de `--target`.
2. Envie os arquivos validados com `gh release upload "$tag" -R "$repo" "$assets"/*`. Confira `gh release view "$tag" -R "$repo" --json tagName,name,body,isDraft,isPrerelease,assets,url`: compare título, notas, nomes, estado `uploaded`, tamanhos e SHA-256 quando disponível. Em caso de erro, mantenha o rascunho e informe o link. Não sobrescreva assets.
3. Reconsulte o último estável. Se a versão for mais nova, publique com `gh release edit "$tag" -R "$repo" --draft=false --prerelease=false --latest`. Para uma versão anterior explicitamente solicitada, use `--latest=false` para preservar o canal de atualização.
4. Verifique novamente o release público, os anexos, o SHA da tag e `gh api "repos/$repo/releases/latest" --jq .tag_name`. Informe os links do CI e do release, versão, SHA, total de arquivos e qual versão ficou como Latest. Se alguma conferência falhar, descreva o estado real sem recriar o release.
