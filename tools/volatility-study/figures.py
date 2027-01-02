"""그림: python figures.py <study.py 출력 폴더>  → profile.png, groups.png"""
import sys
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt, numpy as np, pandas as pd
o = sys.argv[1]; D = pd.read_csv(f"{o}/events.csv"); E = pd.read_csv(f"{o}/effects.csv")
INK, SUB, GRID = "#191919", "#666666", "#e6e6e6"
C = {"ev": "#257de0", "size": "#f47230", "state": "#00b894"}
N = {"ev": "급증 종목", "size": "같은 날 비슷한 시총·가격", "state": "같은 날 비슷하게 움직이던 종목"}
plt.rcParams.update({"font.family": "Malgun Gothic", "axes.unicode_minus": False, "text.color": INK, "axes.labelcolor": SUB, "xtick.color": SUB, "ytick.color": SUB,
                     "axes.edgecolor": GRID, "axes.spines.top": False, "axes.spines.right": False, "font.size": 11})
x = D[(D.src != "보관소") & D.state_rng0.notna()]; q = range(-5, 6)
fig, ax = plt.subplots(1, 2, figsize=(12, 5.2))
for a, (m, t) in zip(ax, (("rng", "하루 고저폭"), ("vol", "거래량"))):
    a.axvspan(-.5, .5, color="#f3f3f3", zorder=0); a.axhline(1, color="#bbbbbb", lw=1)
    for g in ("size", "state", "ev"):
        y = [np.exp(x[f"pf_{m}_{g}_{k}"].mean()) for k in q]
        a.plot(q, y, color=C[g], lw=2, marker="o", ms=6, mec="white", mew=1.2, label=N[g])
    a.set_title(f"{t} (직전 20일 평균 = 1)", loc="left", fontsize=12); a.set_xticks(list(q)); a.set_xticklabels(["급증일" if k == 0 else f"{k:+d}" for k in q])
    a.set_xlabel("거래일"); a.yaxis.grid(True, color=GRID); a.set_axisbelow(True); a.set_ylim(.6, 1.4)
h, l = ax[0].get_legend_handles_labels()
fig.legend(h[::-1], l[::-1], loc="upper left", bbox_to_anchor=(.045, .9), ncol=3, frameon=False)
fig.suptitle("급증일에 이미 커져 있고, 다음 날에는 평소(20일 평균) 수준으로 돌아온다", x=.05, ha="left", fontsize=14, fontweight="bold")
fig.text(.05, .015, f"실측(가을·12월) 급증 첫날 {len(x)}건, 비슷하게 움직이던 비교 종목이 있는 사건만. 기하평균.", color=SUB, fontsize=9)
fig.tight_layout(rect=(.03, .03, 1, .86)); fig.savefig(f"{o}/profile.png", dpi=150); plt.close(fig)

G = [g for g in E.group.unique()]
fig, ax = plt.subplots(1, 3, figsize=(14, 7.4), sharey=True)
for a, (m, t) in zip(ax, (("range", "고저폭"), ("volume", "거래량"), ("absret", "|수익률|"))):
    a.axvline(1, color="#999999", lw=1)
    for i, g in enumerate(G):
        for s, dy in (("size", -.17), ("state", .17)):
            r = E[(E.group == g) & (E.metric == m) & (E.h == 1) & (E.vs == s)].iloc[0]
            a.plot([max(r.lo, .5), min(r.hi, 3)], [i + dy] * 2, color=C[s], lw=2, solid_capstyle="round"); a.plot(r.est, i + dy, "o", color=C[s], ms=8, mec="white", mew=1.2, label=N[s] + " 대비" if i == 0 else None)
    a.set_xscale("log"); a.set_xlim(.5, 3); a.set_xticks([.5, .7, 1, 1.5, 2, 3]); a.set_xticklabels(["0.5", "0.7", "1", "1.5", "2", "3배"]); a.minorticks_off()
    a.set_title(f"다음 날 {t}", loc="left", fontsize=12); a.xaxis.grid(True, color=GRID); a.set_axisbelow(True); a.tick_params(axis="y", length=0)
n = E[(E.metric == "range") & (E.h == 1) & (E.vs == "size")].set_index("group").n
ax[0].set_yticks(range(len(G))); ax[0].set_yticklabels([f"{g}  n={n[g]}" for g in G], color=INK); ax[0].invert_yaxis()
h, l = ax[0].get_legend_handles_labels(); fig.legend(h, l, loc="upper left", bbox_to_anchor=(.01, .945), ncol=2, frameon=False)
fig.suptitle("비슷한 크기 종목보다는 크지만, 이미 비슷하게 움직이던 종목과는 차이가 작다", x=.015, ha="left", fontsize=14, fontweight="bold")
fig.text(.015, .012, "점 = 급증 종목 ÷ 비교군, 선 = 95% 신뢰구간(주·종목 군집 중 넓은 쪽, 다중 비교 보정 전). 축 밖(0.5~3배)은 잘림.", color=SUB, fontsize=9)
fig.tight_layout(rect=(0, .03, 1, .9)); fig.savefig(f"{o}/groups.png", dpi=150)
