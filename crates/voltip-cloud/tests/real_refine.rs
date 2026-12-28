#![allow(clippy::unwrap_used, clippy::expect_used)]
//! AI clean-up against a service the user has set up (docs/dictation.md §3.7, §21), through the same
//! configuration and client as the app's. Ignored; it reaches the network, needs a key and costs a
//! little:
//!
//! ```text
//! VOLTIP_REAL_REFINE_URL=https://api.deepseek.com VOLTIP_REAL_REFINE_MODEL=deepseek-flash \
//!   VOLTIP_REAL_REFINE_KEY=<key> cargo test -p voltip-cloud --test real_refine -- --ignored --nocapture
//! ```
//!
//! `VOLTIP_REAL_REFINE_ROUNDS` (default 3) says how often each take is sent.

use std::time::Instant;

use voltip_core::RemoteService;
use voltip_refine::{Preset, PromptHints, RefineClient};

/// Takes of several lengths, each with a word that has to survive.
const TAKES: [(&str, &str); 9] = [
    ("嗯", ""),
    ("好的收到", "收到"),
    ("嗯那个明天上午十点我们开个会吧然后把上周的数据带过来啊不对是上上周的", "上上周"),
    ("那个下周三下午两点咱们跟客户过一下方案吧然后你把报价单准备好哦对了最好打印三份", "报价单"),
    ("各位明天的培训改到后天上午九点了还是在三楼会议室没报名的今天下班前找小李报一下名啊不对找小陈", "小陈"),
    ("你觉得我们应该用postgres还是mongodb存用户的聊天记录数据量大概每天五百万条要能按用户和时间查询而且保留半年就行", "半年"),
    ("so um I think we should uh ship the fix on friday and then then monitor the logs over the weekend", "Friday"),
    (
        "帮我做一个待办清单的网页应用要能添加删除和标记完成数据存在浏览器本地不需要后端界面要支持深色模式手机上也要能用然后不要用任何框架就用原生的html css和javascript写完之后告诉我怎么在本地运行",
        "深色",
    ),
    (
        "今天这个项目的复盘我大概讲三个部分吧第一个部分是进度我们原计划是九月底上线实际上是十月十五号上线晚了半个月主要原因是支付接口那边联调的时候发现对方的测试环境一直不稳定第二个部分是质量上线以后一共收到了二十七个问题其中有四个是比较严重的都已经在两天之内修复了剩下的都排到了下个版本第三个部分是后面的安排嗯首先我们要把自动化测试补上特别是支付和退款这两条路径然后监控告警这块要加上短信通知不能只发邮件因为周末没有人看邮件最后就是文档新来的同事反馈说部署文档跟实际的步骤对不上这个由小周负责月底之前更新完大家看看还有没有要补充的没有的话我们就按这个来",
        "小周",
    ),
];

/// Issue #311: about half of the takes sent to `deepseek-flash` came back cut off, because the model had
/// spent the answer's budget on thinking. Every take is answered in full, with every preset.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "reaches a clean-up service: VOLTIP_REAL_REFINE_URL, VOLTIP_REAL_REFINE_MODEL and VOLTIP_REAL_REFINE_KEY"]
async fn real_takes_of_every_length_are_answered_in_full() {
    let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name}"));
    let model = var("VOLTIP_REAL_REFINE_MODEL");
    let remote = RemoteService { url: var("VOLTIP_REAL_REFINE_URL"), model, key: Some(var("VOLTIP_REAL_REFINE_KEY")), ..RemoteService::default() };
    let rounds: usize = std::env::var("VOLTIP_REAL_REFINE_ROUNDS").ok().and_then(|n| n.parse().ok()).unwrap_or(3);
    let client = RefineClient::new(voltip_cloud::refine_config(&remote, false, &voltip_net::Network::new())).expect("client");
    let (mut failed, mut times) = (Vec::new(), Vec::new());
    for preset in [Preset::Proofread, Preset::Prompt, Preset::Notes, Preset::Formal] {
        for (take, word) in TAKES {
            let language = Some(if take.is_ascii() { "en" } else { "zh" });
            for round in 0..rounds {
                let started = Instant::now();
                let answer = client.refine_with(take, &PromptHints { preset, language, ..PromptHints::default() }).await;
                let ms = started.elapsed().as_millis();
                times.push(ms);
                let chars = take.chars().count();
                match answer {
                    Ok(answer) => {
                        if round == 0 || preset == Preset::Prompt {
                            println!("{} · {chars} chars · {ms} ms · {}", preset.name(), answer.text);
                        }
                        if !answer.text.contains(word) {
                            failed.push(format!("{} · {chars} chars: 「{word}」 is gone", preset.name()));
                        }
                    }
                    // Nothing but a filler word: nothing is left of it.
                    Err(voltip_refine::RefineError::EmptyAnswer) if word.is_empty() => {}
                    Err(error) => failed.push(format!("{} · {chars} chars · {ms} ms: {error}", preset.name())),
                }
            }
        }
    }
    times.sort_unstable();
    println!("{} requests, median {} ms, slowest {} ms, failed {}", times.len(), times[times.len() / 2], times[times.len() - 1], failed.len());
    assert!(failed.is_empty(), "{failed:#?}");
}
