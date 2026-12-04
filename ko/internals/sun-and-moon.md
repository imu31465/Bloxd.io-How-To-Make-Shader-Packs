# 태양과 달

> 대상 API: 5 · 문서 유형: 기술 참조

`bloxdSunDirection()`은 태양 방향 버퍼를 읽는다. 이 버퍼는 스카이박스 종류가 바뀔 때만 갱신된다. 판단 기준은 하늘에 태양이 보이는지가 아니라 **스카이박스의 종류가 `earth`인지 여부**이다.

| 스카이박스 | `bloxdSunDirection()` |
|---|---|
| `default` (절차적 하늘) | 0이 아님 (기본값은 아래 참조) |
| `gloomy` / `interstellar` / `space_*` (큐브 텍스처) | **항상 (0,0,0)** |

`bloxdSunDirection()`이 영벡터가 아닌 값을 반환할 때 달의 방향은 태양의 반대쪽인 `-bloxdSunDirection()`이다(엔진이 달을 태양의 정반대 위치에 둔다). 영벡터를 반환하면 이 함수만으로는 실제 달의 방향을 알 수 없다. 밤인지는 태양의 고도로 판단한다. `bloxdSunDirection().y < 0`(태양이 지평선 아래)일 때 달은 지평선 위에 있다. 기본 월드에서는 태양이 고정되어 있으므로 달도 움직이지 않는다. 달은 낮과 밤의 주기를 구현한 월드에서만 움직인다.

기본 월드의 태양 방향은 약 `(-0.56, 0.81, -0.18)`이다 (`inclination` = −0.2 / `azimuth` = 0.55에서 계산한 정적 단위 벡터). 배포할 셰이더 팩을 테스트할 때 하이라이트 방향을 가늠하는 기준값으로 사용할 수 있다.

엔진에는 낮과 밤의 주기가 내장되어 있지 않다. `inclination`은 정적인 값이며, 낮과 밤의 변화를 구현한 월드는 게임 로직에서 이 값을 갱신한다. `bloxdSunDirection()`은 그 변경 사항을 반영한다.

지형 조명에는 씬 시작 시 생성되는 방향광 2개만 사용되며, **방향과 강도는 낮과 밤에 관계없이 고정되어 있다**. 즉, 지형의 밝기는 시간에 따라 변하지 않는다. 낮과 밤의 시각적 차이는 스카이박스와 `bloxdSunDirection()`으로만 표현된다. 밤에 지형을 어둡게 만들려는 셰이더 팩은 `bloxdSunDirection()`을 바탕으로 시간대를 직접 추정해야 한다 ([야간 표현 설계](../guides/night.md)의 `sunPresent` 기법 참조).

## 엔진이 이들을 그리는 방식 (그래서 팩은 다시 그린다)

태양·달·별에는 **훅이 없다** — 「스카이박스와 태양·달·별은 훅을 쓰지 않는다」는 헤더 자신의 표현이다. 렌더러의 하늘 파이프라인이 그리는 것:

| 천체 | 실체 | 각 크기 |
|---|---|---|
| 태양 | 카메라를 향한 1×1 빌보드 평면. 거리의 12% 로 확대되며 `dayNight/sun.png` (8×8. 노란 테를 둔 흰 사각형) 를 입힌다 | `2 × atan(0.06)` ≈ **6.9°** |
| 달 | 같은 구조를 10% 로. `dayNight/moon.png` (8×8. 옅은 2색 사각형) 를 입힌다 | `2 × atan(0.05)` ≈ **5.7°** |
| 별 | 큰 상자에 입힌 휘도 큐브맵 (`dayNight/stars_*.png`), 가산 블렌딩 | 하늘 전체 |

위치는 태양이 정확히 `bloxdSunDirection()`, 달이 그 부호 반전이다 (같은 스카이박스의 `inclination`/`azimuth`/`up` 에서, 또는 월드가 설정하면 명시적인 `sunPosition` 에서 계산). 카메라 far 평면의 80% 거리에 놓이며 포그는 무시한다. 불투명도는 게임의 낮밤 설정에서 오며 — Sky 훅이 `sky.sunOpacity` / `moonOpacity` / `starOpacity` 로 받는 것과 같은 값이다 (숨겨졌을 때 0, 그 외에는 0–1 로 클램프).

당신의 하늘색 위에 겹쳐지는 그리기 순서는 `BloxdSkyIn` 의 주석대로: **포그, 그다음 낮밤 사이클의 별, 그다음 그 태양과 달**. 따라서 `bloxdSkyLight` 의 그림은 언제나 게임의 포그 *아래* 에 있고 빌보드는 그 *위* 에 있다 — 충실한 대체물도 지평선 근처의 포그 낀 태양을 감수해야 한다.

### cover 파이프라인

`bloxdSetCloudCover(cover)` — Sky 훅에서만 호출 가능 — 이 당신의 그림과 네이티브 천체를 잇는 다리다. 하늘 픽셀마다 0 (맑음, 기본값) 부터 1 (완전히 덮음) 까지의 cover 를 기록하고, 마지막 호출이 유효하다. 엔진은 그 후 별·태양·달을 「남겨 둔 맑은 몫만큼」 (`1 − cover`) 그린다: cover 1 이면 셋 모두 당신이 그린 것 — 구름, 스카이라인, 행성, 또는 [하늘·태양·달 레시피](../recipes/sky.md)의 대체 태양 — 뒤로 숨는다. `bloxdSky` 를 통해서는 아무 일도 일어나지 않으며, Sky 훅만이 여기에 닿을 수 있다.

알아 둘 만한 귀결이 두 개 있다:

- **cover 는 픽셀 단위이지 천체별이 아니다.** 같은 픽셀에서 태양만 숨기고 별을 남길 수는 없다. 셋이 함께 어두워진다.
- **빌보드는 포그를 받지 않는다** (`applyFog` 끄기, 포그 패스 뒤에 그림). 대체물은 받는다. 그려 넣은 태양은 지평선의 아지랑이에 녹아드는데, 네이티브라면 또렷하게 남아 있을 자리다.

### 지구 하늘 자신의 태양 원반

빌보드와는 별개로, `bloxdDefaultSkyLight` 의 Preetham 계열 산란에는 하늘색에 구워 넣은 작은 태양 원반 (약 0.53°. 빌보드 크기가 아니라 실제 태양 크기) 이 있고, 태양 방향 주위의 rayleigh/mie 글로우도 있다. 하늘색의 일부이므로 `bloxdSky(direction)` 는 이것을 (훅이 그린 것과 함께) **포함**하며, 빌보드 태양·달·별과 포그는 제외된다. `bloxdDefaultSkyLight(sky)` 에서 출발해 `colour` 를 덮어쓰면 남고, 백지에서 그리면 잃는다.

## R-A. 달빛 효과

달이 지평선 위에 있을 때만 푸른빛이 도는 흰색 Lambert 조명과 약한 정반사광을 더한다. 태양이 고정된 기본 월드에서는 `moonUp`이 0이므로 아무 효과도 나타나지 않는다. **이 달빛 효과는 낮과 밤의 주기를 구현한 월드에서만 활성화된다.**

```wgsl
fn bloxdTerrainLight(s: BloxdSurface, l: BloxdLightIn) -> BloxdLight {
    var out = bloxdDefaultLight(s, l);
    if (bloxdLit()) {
        // 태양 방향 벡터가 영벡터가 아닐 때만 달이 태양의 반대쪽에 있다.
        let moonDir = -bloxdSunDirection();
        let moonUp  = smoothstep(0.0, 0.15, moonDir.y);
        if (moonUp > 0.0) {
            let n     = normalize(l.normal);
            let diff  = max(0.0, dot(n, moonDir));
            let view  = normalize(bloxdEyePosition() - l.position);
            let halfV = normalize(moonDir + view);
            let spec  = pow(max(0.0, dot(n, halfV)), 48.0) * 0.25;
            out.colour += vec3f(0.10, 0.14, 0.24) * (diff * 0.6 + spec) * moonUp;
        }
    }
    return out;
}
```

## 관련 문서

- [하늘·태양·달 레시피](../recipes/sky.md) — 네이티브 천체를 숨기고 다시 그리기, 형상, 별, 노을
- [구름 레시피](../recipes/clouds.md) — 구름 텍스처와 cover 로 구동되는 구름
- [Sky 훅](../api/hooks.md) · [BloxdSkyIn](../api/structures.md) · [bloxdSetCloudCover](../api/functions.md#bloxdsetcloudcover)
