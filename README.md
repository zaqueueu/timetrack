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
- **Categorias**: peso de cada categoria num mapa de blocos e a abertura de cada uma: janelas com barra de tempo e visitas, números (blocos contínuos, dias com uso, duração média e maior bloco, média por dia ativo, concentração), calendário dos dias (ou horas, na visão de dia), divisão manhã/tarde e uma frase de leitura. No fim, pontos de atenção: janelas que caíram em mais de uma categoria, tempo sem regra e categorias com menos de 2%.
- **Detalhe da janela** (clique no nome de uma janela): visitas, duração média e maior visita, comparação com o período anterior, horário típico, de onde você veio e para onde foi, cada visita com início e fim, primeira e última vez e o total do histórico.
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
  insights.py    abertura por categoria e detalhe da janela
  db.py          SQLite, esquema, regras e configurações padrão
  server.py      servidor HTTP local + API
  static/        painel (HTML, CSS, JS, sem bibliotecas externas)
tests/           testes automatizados
```

Testes: `py -m unittest discover -s tests`

## Fonte Lufga

O painel usa a Lufga se ela estiver instalada no Windows; caso contrário, usa Segoe UI.

## Próximos passos possíveis

- URL da aba do navegador (exige extensão do navegador; hoje usa o título da aba).
- Metas de dedicação por atividade e resumo semanal.
- Níveis extras de classificação (projeto/departamento) e empacotamento em `.exe` com PyInstaller.
