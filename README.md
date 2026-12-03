# TimeTrack — gestão do próprio tempo

Monitor local de produtividade para Windows. Registra qual janela está **efetivamente ativa**, por quanto tempo, e classifica o tempo por atividade com regras editáveis. Tudo fica neste computador.

## Como usar

| Arquivo | O que faz |
| --- | --- |
| `INICIAR.bat` | Inicia o TimeTrack em segundo plano (ícone perto do relógio) e abre o painel em http://127.0.0.1:8790 |
| `INSTALAR_INICIALIZACAO.bat` | Faz o TimeTrack iniciar junto com o Windows (sem abrir o painel) |
| `REMOVER_INICIALIZACAO.bat` | Desfaz o início automático |

O início automático também pode ser ligado e desligado pelo interruptor **Iniciar com o Windows** em Configurações, ou pelo ícone na bandeja. É só um atalho na pasta Inicializar do usuário: não mexe no registro nem pede administrador.

Pelo ícone na bandeja: **Abrir painel**, **Pausar monitoramento**, **Iniciar com o Windows** e **Encerrar**. Abrir o `INICIAR.bat` com o TimeTrack já rodando só abre o painel.

Requisitos: Python 3.11+ e `py -m pip install -r requirements.txt` (pystray e Pillow, só para o ícone da bandeja; sem eles o app roda sem ícone e é encerrado pelo painel em Configurações).

## O painel

- **Painel**: tempo monitorado, ativo e inativo; trocas de contexto (total e por hora); tempo em concentração (blocos de 25 min ou mais na mesma atividade, ignorando interrupções de menos de 1 min); maior bloco contínuo; tempo por aplicativo; distribuição por atividade; linha do tempo do dia; tempo ativo por hora/dia/mês. Visões de dia, semana, mês e ano.
- **Análise**: mapa de calor (dia da semana × hora), calendário do mês/ano, atividades empilhadas por dia, mapa de blocos atividade → janela (clique para descer um nível), fragmentação do foco (quanto tempo você fica numa janela antes de trocar) e trocas mais frequentes entre programas e entre atividades. Dá para filtrar tudo por uma atividade.
- **Detalhe da atividade** (clique numa atividade em qualquer tela): tempo e comparação com o período anterior, concentração, horário típico, dia da semana, janelas e programas, maiores blocos contínuos e as regras que classificam ali.
- **Detalhe da janela** (clique numa janela): visitas, duração média e maior visita, horário típico, de onde você veio e para onde foi, primeira e última vez e o total de todo o histórico.
- Os indicadores do Painel mostram a diferença em relação ao período anterior.
- **Atividades**: cada janela/documento usado no período. **Reclassificar** corrige a categoria (só no período ou em todo o histórico) e, opcionalmente, cria uma regra para as próximas vezes. Também é possível excluir o histórico de uma janela.
- **Regras**: avaliadas da menor para a maior prioridade; a primeira que casa define a categoria. Comparação por "contém", "é igual a" ou expressão regular, no título da janela e/ou no processo. **Reaplicar ao histórico** corrige o passado sem tocar nas correções manuais.
- **Exportar para Excel**: CSV com `;` e acentuação correta, abre direto no Excel.

## Como o tempo é contado

- A janela em primeiro plano é consultada a cada 2 s. Trechos contínuos na mesma janela viram uma única linha no banco.
- Sem teclado/mouse por 5 min (configurável), o período vira **Inatividade**, contado a partir da última entrada. Inatividade não é tratada como improdutiva: pode ser reunião ou leitura.
- Tela bloqueada conta como inatividade; com o PC suspenso, nada é contado.

## Privacidade

- Sem capturas de tela, sem registro de teclas e sem leitura do conteúdo dos documentos: só o nome do programa e o título da janela.
- Regras marcadas como **Privado** gravam o tempo sem o título (ex.: banco, saúde).
- O painel só aceita conexões do próprio computador (`127.0.0.1`), e a API recusa pedidos vindos de outros sites.
- O banco fica em `%LOCALAPPDATA%\TimeTrack\timetrack.db`, **fora do Google Drive** de propósito: sincronizar um SQLite aberto corrompe o arquivo. Para backup, copie esse arquivo com o TimeTrack encerrado.

## Estrutura

```
timetrack/
  app.py         ponto de entrada e ícone da bandeja
  startup.py     liga/desliga o início com o Windows
  tracker.py     motor de monitoramento (sessões, inatividade, pausa, suspensão)
  winapi.py      janela ativa e inatividade via API do Windows (ctypes, sem dependências)
  classifier.py  regras de classificação
  reports.py     indicadores, séries, linha do tempo, exportação CSV
  insights.py    análise, detalhe da atividade e detalhe da janela
  db.py          SQLite, esquema, regras e configurações padrão
  server.py      servidor HTTP local + API
  static/        painel (HTML, CSS, JS, sem bibliotecas externas)
tests/           testes automatizados
```

Testes: `py -m unittest discover -s tests`

## Fonte Lufga

O painel segue o design system (menu verde-escuro, verde-prestes no item ativo, nos botões e nos números) e usa a Lufga se ela estiver instalada no Windows ou se os arquivos estiverem em `timetrack/static/brand/` (`lufga-300.woff` … `lufga-800.otf`). Essa pasta fica fora do Git porque a fonte é licenciada; sem ela, o painel usa Segoe UI.

## Próximos passos possíveis

- URL da aba do navegador (exige extensão do navegador; hoje usa o título da aba).
- Metas de dedicação por atividade e resumo semanal.
- Níveis extras de classificação (projeto/departamento) e empacotamento em `.exe` com PyInstaller.
