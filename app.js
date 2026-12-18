"use strict";
function buildProfile(segments, smoothing, distanceBetween) {
  const profile = [];
  let distance = 0;
  let ascent = 0;
  let descent = 0;
  for (const segment of segments) {
    let previous = null;
    let altitude = null;
    for (const point of segment) {
      if (
        !Number.isFinite(point.lat) ||
        Math.abs(point.lat) > 90 ||
        !Number.isFinite(point.lon) ||
        Math.abs(point.lon) > 180
      ) {
        throw new Error("Une coordonnée GPS est absente ou invalide.");
      }
      if (!Number.isFinite(point.ele)) {
        throw new Error(
          "Des altitudes sont absentes du GPX. Un profil complet nécessite une altitude pour chaque point.",
        );
      }
      const step = previous ? distanceBetween(previous, point) : 0;
      if (!Number.isFinite(step) || step < 0) {
        throw new Error("Distance GPS invalide.");
      }
      distance += step;
      const nextAltitude =
        altitude === null || smoothing === 0
          ? point.ele
          : altitude +
            (1 - Math.exp(-step / smoothing)) * (point.ele - altitude);
      if (previous) {
        const change = nextAltitude - altitude;
        ascent += Math.max(change, 0);
        descent += Math.max(-change, 0);
      }
      const timestamp = point.time instanceof Date ? point.time.getTime() : NaN;
      profile.push({
        distance,
        altitude: nextAltitude,
        rawAltitude: point.ele,
        ascent,
        descent,
        timestamp: Number.isFinite(timestamp) ? timestamp : null,
        breakBefore: previous === null,
      });
      previous = point;
      altitude = nextAltitude;
    }
  }
  if (profile.length < 2 || distance === 0) {
    throw new Error(
      "Le GPX doit contenir au moins deux points reliés et un parcours de distance non nulle.",
    );
  }
  return profile;
}
function nearestIndex(points, distance) {
  let left = 0;
  let right = points.length - 1;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (points[middle].distance < distance) left = middle + 1;
    else right = middle;
  }
  return left > 0 &&
    distance - points[left - 1].distance < points[left].distance - distance
    ? left - 1
    : left;
}
function buildTimeline(points, maxTicks = 7) {
  if (
    points.length < 2 ||
    points.some(
      (point, index) =>
        !Number.isFinite(point.timestamp) ||
        (index > 0 && point.timestamp < points[index - 1].timestamp),
    )
  )
    return null;
  const start = points[0].timestamp;
  const duration = points[points.length - 1].timestamp - start;
  if (duration <= 0) return null;
  const targetStep = duration / Math.max(1, maxTicks - 1) / 1000;
  const intervals = [
    1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600,
    43200, 86400,
  ];
  const step =
    (targetStep > 86400
      ? Math.ceil(targetStep / 86400) * 86400
      : intervals.filter((interval) => interval <= targetStep).pop() || 1) *
    1000;
  const ticks = [{ elapsed: 0, distance: points[0].distance }];
  let index = 1;
  for (let elapsed = step; elapsed < duration; elapsed += step) {
    const timestamp = start + elapsed;
    while (index < points.length - 1 && points[index].timestamp < timestamp)
      index++;
    const before = points[index - 1];
    const after = points[index];
    if (after.timestamp === timestamp) {
      ticks.push({ elapsed, distance: after.distance });
    } else if (!after.breakBefore && after.timestamp > before.timestamp) {
      const fraction =
        (timestamp - before.timestamp) / (after.timestamp - before.timestamp);
      ticks.push({
        elapsed,
        distance:
          before.distance + fraction * (after.distance - before.distance),
      });
    }
  }
  ticks.push({
    elapsed: duration,
    distance: points[points.length - 1].distance,
  });
  return { duration, ticks };
}
function formatElapsed(milliseconds) {
  const seconds = Math.round(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  if (hours)
    return `${hours} h ${String(minutes).padStart(2, "0")}${remainder ? ` min ${remainder} s` : ""}`;
  if (minutes) return `${minutes} min${remainder ? ` ${remainder} s` : ""}`;
  return `${seconds} s`;
}
function detectSlopeChanges(points, threshold, windowMeters) {
  if (!(threshold > 0) || !(windowMeters > 0)) return [];
  const changes = [];
  let start = 0;
  while (start < points.length) {
    let end = start + 1;
    while (end < points.length && !points[end].breakBefore) end++;
    const altitudeAt = (distance) => {
      let left = start;
      let right = end - 1;
      while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (points[middle].distance < distance) left = middle + 1;
        else right = middle;
      }
      const after = points[left];
      if (after.distance === distance || left === start) return after.altitude;
      const before = points[left - 1];
      return (
        before.altitude +
        ((after.altitude - before.altitude) * (distance - before.distance)) /
          (after.distance - before.distance)
      );
    };
    const candidates = [];
    for (let index = start; index < end; index++) {
      const point = points[index];
      if (
        point.distance - windowMeters < points[start].distance ||
        point.distance + windowMeters > points[end - 1].distance
      )
        continue;
      const beforeOuter = altitudeAt(point.distance - windowMeters);
      const beforeInner = altitudeAt(point.distance - windowMeters / 2);
      const afterInner = altitudeAt(point.distance + windowMeters / 2);
      const afterOuter = altitudeAt(point.distance + windowMeters);
      const before = ((point.altitude - beforeOuter) / windowMeters) * 100;
      const after = ((afterOuter - point.altitude) / windowMeters) * 100;
      const change = after - before;
      const direction = Math.sign(change);
      const nearChange =
        ((afterInner - 2 * point.altitude + beforeInner) / (windowMeters / 2)) *
        100;
      const farChange =
        ((afterOuter - afterInner - beforeInner + beforeOuter) /
          (windowMeters / 2)) *
        100;
      if (
        before * after < 0 ||
        Math.abs(change) + 1e-8 < threshold ||
        direction * nearChange + 1e-8 < threshold / 2 ||
        direction * farChange + 1e-8 < threshold / 2
      )
        continue;
      candidates.push({
        pointIndex: index,
        distance: point.distance,
        altitude: point.altitude,
        before,
        after,
        change,
        kind: "change",
      });
    }
    const minimumRelief = (threshold * windowMeters) / 200;
    const extrema = [];
    let trend = 0;
    let lowIndex = start;
    let highIndex = start;
    let extremeIndex = start;
    let plateauEnd = start;
    for (let index = start + 1; index < end; index++) {
      const altitude = points[index].altitude;
      if (trend === 0) {
        if (altitude < points[lowIndex].altitude) lowIndex = index;
        if (altitude > points[highIndex].altitude) highIndex = index;
        if (altitude - points[lowIndex].altitude >= minimumRelief) {
          if (lowIndex > start)
            extrema.push({
              index: lowIndex,
              plateauEnd: lowIndex,
              direction: -1,
            });
          trend = 1;
        } else if (points[highIndex].altitude - altitude >= minimumRelief) {
          if (highIndex > start)
            extrema.push({
              index: highIndex,
              plateauEnd: highIndex,
              direction: 1,
            });
          trend = -1;
        }
        if (trend) {
          extremeIndex = index;
          plateauEnd = index;
        }
      } else if (trend * (altitude - points[extremeIndex].altitude) > 1e-7) {
        extremeIndex = index;
        plateauEnd = index;
      } else if (Math.abs(altitude - points[extremeIndex].altitude) < 1e-7) {
        if (plateauEnd !== index - 1) extremeIndex = index;
        plateauEnd = index;
      } else if (
        trend * (points[extremeIndex].altitude - altitude) + 1e-8 >=
        minimumRelief
      ) {
        extrema.push({ index: extremeIndex, plateauEnd, direction: trend });
        trend = -trend;
        extremeIndex = index;
        plateauEnd = index;
      }
    }
    extrema.forEach((extremum, position) => {
      const { index, plateauEnd: lastPlateauIndex, direction } = extremum;
      const beforeIndex =
        position > 0 ? extrema[position - 1].plateauEnd : start;
      const afterIndex =
        position < extrema.length - 1 ? extrema[position + 1].index : end - 1;
      const beforeSpan = points[index].distance - points[beforeIndex].distance;
      const afterSpan =
        points[afterIndex].distance - points[lastPlateauIndex].distance;
      if (beforeSpan < windowMeters / 2 || afterSpan < windowMeters / 2) return;
      const middleDistance =
        (points[index].distance + points[lastPlateauIndex].distance) / 2;
      let pointIndex = index;
      while (
        pointIndex < lastPlateauIndex &&
        Math.abs(points[pointIndex + 1].distance - middleDistance) <
          Math.abs(points[pointIndex].distance - middleDistance)
      )
        pointIndex++;
      const point = points[pointIndex];
      const beforeOuter = points[beforeIndex].altitude;
      const afterOuter = points[afterIndex].altitude;
      const beforeInner = altitudeAt(
        points[index].distance - Math.min(windowMeters / 2, beforeSpan / 2),
      );
      const afterInner = altitudeAt(
        points[lastPlateauIndex].distance +
          Math.min(windowMeters / 2, afterSpan / 2),
      );
      const prominence = Math.min(
        direction * (point.altitude - beforeOuter),
        direction * (point.altitude - afterOuter),
      );
      const support = Math.min(
        direction * (beforeInner - beforeOuter),
        direction * (afterInner - afterOuter),
      );
      if (
        prominence + 1e-8 >= minimumRelief &&
        support + 1e-8 >= minimumRelief / 4
      ) {
        const before = ((point.altitude - beforeOuter) / beforeSpan) * 100;
        const after = ((afterOuter - point.altitude) / afterSpan) * 100;
        candidates.push({
          pointIndex,
          distance: point.distance,
          altitude: point.altitude,
          before,
          after,
          change: after - before,
          prominence,
          kind: direction > 0 ? "summit" : "valley",
        });
      }
    });
    candidates.sort(
      (first, second) =>
        Number(second.kind !== "change") - Number(first.kind !== "change") ||
        (second.prominence || 0) - (first.prominence || 0) ||
        Math.abs(second.change) - Math.abs(first.change) ||
        first.pointIndex - second.pointIndex,
    );
    const occupied = new Map();
    for (const candidate of candidates) {
      const bin = Math.floor(candidate.distance / windowMeters);
      if (
        [bin - 1, bin, bin + 1].some(
          (key) =>
            occupied.has(key) &&
            Math.abs(occupied.get(key).distance - candidate.distance) <
              windowMeters,
        )
      )
        continue;
      occupied.set(bin, candidate);
      changes.push(candidate);
    }
    start = end;
  }
  return changes.sort((first, second) => first.pointIndex - second.pointIndex);
}
function markerLegs(points, markerIndices, pointIndex) {
  const indices = [
    ...new Set([
      0,
      ...markerIndices.filter(
        (index) =>
          Number.isInteger(index) && index >= 0 && index < points.length,
      ),
      points.length - 1,
    ]),
  ].sort((first, second) => first - second);
  let previousIndex = 0;
  let nextIndex = points.length - 1;
  for (const index of indices) {
    if (index < pointIndex) previousIndex = index;
    if (index > pointIndex) {
      nextIndex = index;
      break;
    }
  }
  const point = points[pointIndex];
  const beforeDistance = point.distance - points[previousIndex].distance;
  const afterDistance = points[nextIndex].distance - point.distance;
  const continuous = (first, last) => {
    for (let index = first + 1; index <= last; index++)
      if (points[index].breakBefore) return false;
    return true;
  };
  return {
    previousIndex,
    nextIndex,
    beforeDistance,
    afterDistance,
    beforeSlope:
      beforeDistance > 0 && continuous(previousIndex, pointIndex)
        ? ((point.altitude - points[previousIndex].altitude) / beforeDistance) *
          100
        : null,
    afterSlope:
      afterDistance > 0 && continuous(pointIndex, nextIndex)
        ? ((points[nextIndex].altitude - point.altitude) / afterDistance) * 100
        : null,
  };
}
function personalMarkerIntervals(points, markerIndices) {
  if (points.length < 2) return [];
  const indices = [
    ...new Set(
      markerIndices.filter(
        (index) =>
          Number.isInteger(index) && index >= 0 && index < points.length,
      ),
    ),
  ].sort((first, second) => first - second);
  const intervals = [];
  for (let position = 1; position < indices.length; position++) {
    const startIndex = indices[position - 1];
    const endIndex = indices[position];
    const start = points[startIndex];
    const end = points[endIndex];
    const distance = end.distance - start.distance;
    if (distance <= 0) continue;
    let continuous = true;
    for (let index = startIndex + 1; index <= endIndex; index++)
      if (points[index].breakBefore) continuous = false;
    intervals.push({
      startIndex,
      endIndex,
      distance,
      middleDistance: (start.distance + end.distance) / 2,
      slope: continuous
        ? ((end.altitude - start.altitude) / distance) * 100
        : null,
      ascent: Math.max(0, end.ascent - start.ascent),
      descent: Math.max(0, end.descent - start.descent),
    });
  }
  return intervals;
}
function pointAnnotationLayout(points, markerIndices, width) {
  if (!points.length) return [];
  const total = points[points.length - 1].distance;
  return [...new Set(markerIndices)]
    .sort((first, second) => first - second)
    .map((pointIndex) => {
      const x = 64 + (points[pointIndex].distance / total) * (width - 72);
      const left = Math.max(4, Math.min(width - 50, x - 23));
      return { pointIndex, x, left, top: 0 };
    });
}
function distanceGraduations(distanceKm) {
  if (!(distanceKm > 0)) return [0];
  const target = distanceKm / 10;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step =
    distanceKm >= 10
      ? Math.max(1, Math.floor(target))
      : Math.floor(target / magnitude + 1e-10) * magnitude;
  const intervals = Math.floor(distanceKm / step + 1e-10);
  return Array.from({ length: intervals + 1 }, (_, index) =>
    Number((index * step).toPrecision(12)),
  );
}
function altitudeGraduations(minimum, maximum) {
  const choices = [10, 20, 50, 100, 200, 250].map((step) => {
    const start = Math.floor(minimum / step) * step;
    const intervals = Math.max(
      1,
      Math.floor((maximum - start) / step + 1e-10) + 1,
    );
    return { start, step, intervals, end: start + intervals * step };
  });
  choices.sort(
    (first, second) =>
      Math.abs(first.intervals - 6) - Math.abs(second.intervals - 6) ||
      first.end - second.end ||
      first.step - second.step,
  );
  const choice = choices[0];
  return {
    min: choice.start,
    max: choice.end,
    step: choice.step,
    values: Array.from(
      { length: choice.intervals + 1 },
      (_, index) => choice.start + index * choice.step,
    ),
  };
}
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    buildProfile,
    nearestIndex,
    buildTimeline,
    formatElapsed,
    detectSlopeChanges,
    markerLegs,
    personalMarkerIntervals,
    pointAnnotationLayout,
    distanceGraduations,
    altitudeGraduations,
  };
}
if (typeof document !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    const get = (id) => document.getElementById(id);
    const number = (value, digits = 0) =>
      new Intl.NumberFormat("fr-FR", {
        maximumFractionDigits: digits,
        minimumFractionDigits: digits,
      }).format(value);
    const meters = (value) => `${number(value)} m`;
    const kilometers = (value) => `${number(value / 1000, 2)} km`;
    const inflectionName = (item) =>
      item.kind === "summit"
        ? "Sommet"
        : item.kind === "valley"
          ? "Creux"
          : "Rupture de pente";
    let segments = [];
    let points = [];
    let selected = 0;
    let chart = null;
    let routeName = "";
    let loading = false;
    let timeline = null;
    let inflections = [];
    let manualMarkers = [];
    const markerCategories = {
      etape: { label: "Étape" },
      ravito: { label: "Ravito", icon: "UtensilsCrossed" },
      eau: { label: "Eau", icon: "Droplet" },
      bh: { label: "BH", icon: "X" },
    };
    let selectedManual = null;
    let markerStorageKey = "";
    let pointAnnotations = [];
    let annotationPadding = 10;
    let altitudeAxis = altitudeGraduations(0, 0);
    const status = (message = "") => {
      get("status").textContent = message;
      get("status").hidden = !message;
    };
    if (typeof gpxParser === "undefined" || !window.Chart) {
      status(
        "Impossible de charger les composants locaux. Vérifiez la présence du dossier vendor à côté de cette page.",
      );
      return;
    }
    if (window.lucide) window.lucide.createIcons();
    const parser = new gpxParser();
    function parseGPX(text) {
      const xml = new DOMParser().parseFromString(text, "application/xml");
      if (
        xml.querySelector("parsererror") ||
        xml.documentElement.localName !== "gpx"
      ) {
        throw new Error("Ce fichier n'est pas un document GPX valide.");
      }
      const elements = (name) => [...xml.getElementsByTagNameNS("*", name)];
      let parts = elements("trkseg");
      let isRoute = false;
      if (!parts.length) {
        parts = elements("rte");
        isRoute = true;
      }
      const parsed = [];
      for (const part of parts) {
        const wrapper = document.implementation.createDocument(null, "gpx");
        const parent = isRoute
          ? wrapper.documentElement
          : wrapper.documentElement.appendChild(wrapper.createElement("trk"));
        const normalized = wrapper.createElement(isRoute ? "rte" : "trkseg");
        parent.appendChild(normalized);
        for (const source of [...part.children].filter(
          (child) => child.localName === (isRoute ? "rtept" : "trkpt"),
        )) {
          const point = wrapper.createElement(isRoute ? "rtept" : "trkpt");
          point.setAttribute("lat", source.getAttribute("lat") || "");
          point.setAttribute("lon", source.getAttribute("lon") || "");
          for (const tag of ["ele", "time"]) {
            const sourceValue = [...source.children].find(
              (child) => child.localName === tag,
            );
            if (sourceValue) {
              const value = wrapper.createElement(tag);
              value.textContent = sourceValue.textContent;
              point.appendChild(value);
            }
          }
          normalized.appendChild(point);
        }
        if (!normalized.children.length) continue;
        const reader = new gpxParser();
        reader.parse(new XMLSerializer().serializeToString(wrapper));
        const collection = isRoute ? reader.routes : reader.tracks;
        if (collection[0]?.points.length) parsed.push(collection[0].points);
      }
      const name = [...elements("trk"), ...elements("rte")]
        .flatMap((element) => [...element.children])
        .find((child) => child.localName === "name")
        ?.textContent?.trim();
      return { segments: parsed, name };
    }
    function selectPoint(index, draw = true) {
      selected = Math.max(0, Math.min(points.length - 1, index));
      const point = points[selected];
      if (!point) return;
      get("point-distance").textContent = kilometers(point.distance);
      get("point-altitude").textContent = meters(point.altitude);
      get("point-up").textContent = meters(point.ascent);
      get("point-down").textContent = meters(point.descent);
      const elapsedText = timeline
        ? `Temps : ${formatElapsed(point.timestamp - points[0].timestamp)}`
        : "";
      get("point-time").textContent = elapsedText;
      get("point-time").hidden = !timeline;
      const inflection = inflections.find(
        (item) => item.pointIndex === selected,
      );
      const legs = inflection
        ? markerLegs(
            points,
            [...inflections, ...manualMarkers].map(
              (marker) => marker.pointIndex,
            ),
            selected,
          )
        : null;
      const detailSlope = (value) =>
        Number.isFinite(value) ? `${number(value, 1)} %` : "n.d.";
      const variation =
        legs &&
        Number.isFinite(legs.beforeSlope) &&
        Number.isFinite(legs.afterSlope)
          ? ` · Variation : ${number(Math.abs(legs.afterSlope - legs.beforeSlope), 1)} points`
          : "";
      get("slope-detail").textContent = inflection
        ? `${inflectionName(inflection)} · ${kilometers(inflection.distance)} · Pente : ${detailSlope(legs.beforeSlope)} → ${detailSlope(legs.afterSlope)}${variation}${inflection.prominence ? ` · Relief : ${meters(inflection.prominence)}` : ""}`
        : "Aucune rupture sélectionnée";
      get("position").value = selected;
      get("position").setAttribute(
        "aria-valuetext",
        `${kilometers(point.distance)}, altitude ${meters(point.altitude)}, D+ ${meters(point.ascent)}, D- ${meters(point.descent)}${elapsedText ? `, ${elapsedText}` : ""}`,
      );
      if (draw && chart) chart.draw();
    }
    function renderTimeAxis(instance) {
      const axis = get("time-axis");
      axis.hidden = !timeline;
      get("time-unavailable").hidden = Boolean(timeline);
      const container = get("time-ticks");
      container.replaceChildren();
      if (!timeline) return;
      const scale = instance.scales.x;
      const width = scale.right - scale.left;
      axis.style.marginLeft = `${scale.left}px`;
      axis.style.marginRight = `${instance.width - scale.right}px`;
      const ticks = buildTimeline(
        points,
        Math.max(3, Math.floor(width / 90)),
      ).ticks;
      const total = points[points.length - 1].distance;
      const context = instance.ctx;
      context.save();
      context.font = '11px "Bahnschrift", "Trebuchet MS", sans-serif';
      const endLabel = formatElapsed(timeline.duration);
      const endLeft = width - context.measureText(endLabel).width;
      let previousRight = -Infinity;
      ticks.forEach((tick, index) => {
        const label = formatElapsed(tick.elapsed);
        const labelWidth = context.measureText(label).width;
        const position =
          scale.getPixelForValue(tick.distance / 1000) - scale.left;
        const first = index === 0;
        const last = index === ticks.length - 1;
        const left = first ? 0 : last ? endLeft : position - labelWidth / 2;
        const right = left + labelWidth;
        if (
          !first &&
          !last &&
          (left < previousRight + 10 || right > endLeft - 10)
        )
          return;
        const marker = document.createElement("span");
        marker.className = `time-tick${first ? " start" : last ? " end" : ""}`;
        marker.style.left = `${(tick.distance / total) * 100}%`;
        marker.title = `${label} · ${kilometers(tick.distance)}`;
        const text = document.createElement("span");
        text.textContent = label;
        marker.appendChild(text);
        container.appendChild(marker);
        previousRight = right;
      });
      context.restore();
    }
    function categoryIconRoom() {
      return manualMarkers.reduce((room, marker) => {
        const count = marker.categories.filter(
          (category) => markerCategories[category].icon,
        ).length;
        return Math.max(room, count ? 8 + count * 18 + (count - 1) * 3 + 2 : 0);
      }, 0);
    }
    function preparePointAnnotations() {
      const indices = [...inflections, ...manualMarkers].map(
        (marker) => marker.pointIndex,
      );
      const minimumWidth = Math.max(
        640,
        Math.min(16, new Set(indices).size) * 72 + 80,
      );
      const width = Math.max(get("chart-scroll").clientWidth, minimumWidth);
      pointAnnotations = pointAnnotationLayout(points, indices, width);
      annotationPadding = 10;
      const plotHeight =
        window.innerWidth <= 540 ? 265 : window.innerWidth >= 1500 ? 380 : 330;
      const categoryRoom = categoryIconRoom();
      const height = plotHeight + annotationPadding + categoryRoom;
      const changed =
        get("chart-stage").style.width !== `${width}px` ||
        get("chart-wrap").style.height !== `${height}px`;
      get("chart-stage").style.width = `${width}px`;
      get("chart-wrap").style.height = `${height}px`;
      if (chart) {
        chart.options.layout.padding.top = annotationPadding;
        chart.options.layout.padding.bottom = categoryRoom;
      }
      return changed;
    }
    function renderIntervalAnnotations(instance) {
      const fragment = document.createDocumentFragment();
      const area = instance.chartArea;
      for (const interval of personalMarkerIntervals(
        points,
        manualMarkers.map((marker) => marker.pointIndex),
      )) {
        const x = instance.scales.x.getPixelForValue(
          interval.middleDistance / 1000,
        );
        const label = document.createElement("div");
        label.className = "interval-annotation";
        label.dataset.startIndex = interval.startIndex;
        label.dataset.endIndex = interval.endIndex;
        label.setAttribute("role", "listitem");
        const slope = Number.isFinite(interval.slope)
          ? `${interval.slope >= 0 ? "+" : ""}${number(interval.slope, 1)}%`
          : "n.d.";
        label.setAttribute(
          "aria-label",
          `Intervalle de ${kilometers(points[interval.startIndex].distance)} à ${kilometers(points[interval.endIndex].distance)}, distance ${kilometers(interval.distance)}, pente ${slope}, D+ ${meters(interval.ascent)}, D- ${meters(interval.descent)}`,
        );
        label.style.left = `${x}px`;
        label.style.top = `${area.bottom - 4}px`;
        for (const [index, value] of [
          kilometers(interval.distance),
          slope,
          `+${Math.round(interval.ascent)}m`,
          `-${Math.round(interval.descent)}m`,
        ].entries()) {
          const row = document.createElement("span");
          row.textContent = value;
          if (index === 2 && interval.ascent > interval.descent)
            row.className = "interval-ascent";
          if (index === 3 && interval.descent > interval.ascent)
            row.className = "interval-descent";
          label.appendChild(row);
        }
        fragment.appendChild(label);
      }
      get("interval-labels").replaceChildren(fragment);
    }
    function renderPointAnnotations(instance) {
      renderTimeAxis(instance);
      renderIntervalAnnotations(instance);
      const frame = get("chart-wrap").getBoundingClientRect();
      const intervalBoxes = [...get("interval-labels").children].map(
        (label) => {
          const box = label.getBoundingClientRect();
          return {
            left: box.left - frame.left,
            top: box.top - frame.top,
            right: box.right - frame.left,
            bottom: box.bottom - frame.top,
          };
        },
      );
      const container = get("point-labels");
      const fragment = document.createDocumentFragment();
      const positioned = [];
      for (const item of pointAnnotations) {
        const point = points[item.pointIndex];
        const label = document.createElement("div");
        label.className = "point-annotation";
        label.dataset.pointIndex = item.pointIndex;
        label.setAttribute("role", "listitem");
        label.setAttribute(
          "aria-label",
          `Altitude ${meters(point.altitude)}, distance ${kilometers(point.distance)}, D+ ${meters(point.ascent)}, D- ${meters(point.descent)}, quatre emplacements de temps réservés`,
        );
        const x = instance.scales.x.getPixelForValue(point.distance / 1000);
        const y = instance.scales.y.getPixelForValue(point.altitude);
        item.top = Math.max(instance.chartArea.top + 2, y - 116);
        let left = Math.max(4, Math.min(instance.width - 50, x - 23));
        for (const previous of positioned) {
          if (
            left < previous.left + 46 &&
            left + 46 > previous.left &&
            item.top < previous.top + 86 &&
            item.top + 86 > previous.top
          ) {
            const shifted = previous.left + 49;
            if (shifted <= x - 2 && shifted + 46 <= instance.width - 4)
              left = shifted;
          }
        }
        for (const box of intervalBoxes) {
          if (
            left < box.right + 6 &&
            left + 46 > box.left - 6 &&
            item.top < box.bottom + 8 &&
            item.top + 86 > box.top - 8
          ) {
            item.top = Math.max(
              instance.chartArea.top + 2,
              Math.min(item.top, box.top - 94),
            );
          }
        }
        positioned.push({ left, top: item.top });
        label.style.left = `${left}px`;
        label.style.top = `${item.top}px`;
        for (const value of [
          meters(point.altitude),
          kilometers(point.distance),
          `+${Math.round(point.ascent)}m`,
          `-${Math.round(point.descent)}m`,
        ]) {
          const row = document.createElement("span");
          row.className = value ? "annotation-value" : "annotation-slot";
          row.textContent = value;
          if (!value) row.setAttribute("aria-hidden", "true");
          label.appendChild(row);
        }
        fragment.appendChild(label);
      }
      container.replaceChildren(fragment);
      const categoryFragment = document.createDocumentFragment();
      for (const marker of manualMarkers) {
        const categories = marker.categories.filter(
          (category) => markerCategories[category].icon,
        );
        if (!categories.length) continue;
        const point = points[marker.pointIndex];
        const x = instance.scales.x.getPixelForValue(point.distance / 1000);
        const y = instance.scales.y.getPixelForValue(point.altitude);
        const width = 18;
        const height = categories.length * 18 + (categories.length - 1) * 3;
        const group = document.createElement("div");
        group.className = "point-categories";
        group.dataset.pointIndex = marker.pointIndex;
        group.setAttribute("role", "group");
        group.setAttribute(
          "aria-label",
          `Catégories du repère à ${kilometers(point.distance)}`,
        );
        group.style.left = `${Math.max(4, Math.min(instance.width - width - 4, x - width / 2))}px`;
        const top =
          y + 8 + height > instance.chartArea.bottom - 3
            ? instance.scales.x.bottom + 4
            : y + 8;
        group.style.top = `${Math.min(top, instance.height - height - 4)}px`;
        for (const category of categories) {
          const definition = markerCategories[category];
          const symbol = document.createElement("span");
          symbol.className = `category-symbol category-${category}`;
          symbol.dataset.category = category;
          symbol.title = definition.label;
          symbol.tabIndex = 0;
          symbol.setAttribute("role", "img");
          symbol.setAttribute("aria-label", definition.label);
          if (window.lucide)
            symbol.appendChild(
              window.lucide.createElement(
                window.lucide.icons[definition.icon],
                {
                  width: 12,
                  height: 12,
                  stroke: "currentColor",
                  "stroke-width": category === "bh" ? 3 : 2,
                  fill: category === "eau" ? "currentColor" : "none",
                  "aria-hidden": "true",
                },
              ),
            );
          group.appendChild(symbol);
        }
        categoryFragment.appendChild(group);
      }
      get("point-category-icons").replaceChildren(categoryFragment);
    }
    const cursorPlugin = {
      id: "routeCursor",
      afterLayout: renderPointAnnotations,
      afterDatasetsDraw(instance) {
        if (!points.length) return;
        const point = points[selected];
        const x = instance.scales.x.getPixelForValue(point.distance / 1000);
        const y = instance.scales.y.getPixelForValue(point.altitude);
        const context = instance.ctx;
        context.save();
        context.strokeStyle = "#929b96";
        context.lineWidth = 1;
        context.setLineDash([3, 4]);
        for (const item of pointAnnotations) {
          const marker = points[item.pointIndex];
          const markerX = instance.scales.x.getPixelForValue(
            marker.distance / 1000,
          );
          context.beginPath();
          context.moveTo(markerX, instance.chartArea.bottom);
          context.lineTo(markerX, item.top + 86);
          context.stroke();
        }
        context.strokeStyle = "#23734d";
        context.lineWidth = 1;
        context.setLineDash([4, 4]);
        context.beginPath();
        const annotation = pointAnnotations.find(
          (item) => item.pointIndex === selected,
        );
        context.moveTo(x, annotation ? annotation.top + 86 : y - 10);
        context.lineTo(x, instance.chartArea.bottom);
        context.stroke();
        context.setLineDash([]);
        context.beginPath();
        context.arc(x, y, 5, 0, Math.PI * 2);
        context.fillStyle = "#23734d";
        context.fill();
        context.lineWidth = 2;
        context.strokeStyle = "#ffffff";
        context.stroke();
        context.restore();
      },
    };
    function inflectionData() {
      return inflections.map((item) => ({
        x: item.distance / 1000,
        y: item.altitude,
        ...item,
      }));
    }
    function restoreManualMarkers() {
      const signature = JSON.stringify(
        segments.map((segment) =>
          segment.map((point) => [
            point.lat,
            point.lon,
            point.ele,
            point.time instanceof Date ? point.time.getTime() : null,
          ]),
        ),
      );
      let firstHash = 2166136261;
      let secondHash = 5381;
      for (let index = 0; index < signature.length; index++) {
        firstHash = Math.imul(
          firstHash ^ signature.charCodeAt(index),
          16777619,
        );
        secondHash = Math.imul(secondHash, 33) ^ signature.charCodeAt(index);
      }
      markerStorageKey = `relief:markers:v1:${(firstHash >>> 0).toString(16)}-${(secondHash >>> 0).toString(16)}`;
      const pointCount = segments.reduce(
        (count, segment) => count + segment.length,
        0,
      );
      selectedManual = null;
      manualMarkers = [];
      try {
        const saved = JSON.parse(
          localStorage.getItem(markerStorageKey) || "[]",
        );
        if (!Array.isArray(saved)) return false;
        const seen = new Set();
        manualMarkers = saved
          .filter((marker) => {
            if (
              !marker ||
              !Number.isInteger(marker.pointIndex) ||
              marker.pointIndex < 0 ||
              marker.pointIndex >= pointCount ||
              !/^#[0-9a-f]{6}$/i.test(marker.color) ||
              seen.has(marker.pointIndex)
            )
              return false;
            seen.add(marker.pointIndex);
            return true;
          })
          .map(({ pointIndex, color, categories }) => ({
            pointIndex,
            color,
            categories: Array.isArray(categories)
              ? [
                  ...new Set(
                    categories.filter((category) =>
                      Object.keys(markerCategories).includes(category),
                    ),
                  ),
                ]
              : [],
          }));
        return true;
      } catch {
        return false;
      }
    }
    function saveManualMarkers() {
      try {
      } catch {
        if (manualMarkers.length)
          localStorage.setItem(markerStorageKey, JSON.stringify(manualMarkers));
        else localStorage.removeItem(markerStorageKey);
        status(
          "Sauvegarde locale indisponible : les repères restent visibles pour cette session seulement.",
        );
      }
    }
    function manualMarkerData() {
      return manualMarkers.map((marker) => ({
        ...marker,
        x: points[marker.pointIndex].distance / 1000,
        y: points[marker.pointIndex].altitude,
      }));
    }
    function updateManualControls() {
      const menu = get("manual-selection");
      menu.replaceChildren();
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Choisir un repère";
      menu.appendChild(placeholder);
      manualMarkers.forEach((marker, index) => {
        const option = document.createElement("option");
        option.value = marker.pointIndex;
        option.textContent = `${index + 1} · ${kilometers(points[marker.pointIndex].distance)}`;
        menu.appendChild(option);
      });
      const marker = manualMarkers.find(
        (item) => item.pointIndex === selectedManual,
      );
      menu.value = marker ? String(marker.pointIndex) : "";
      menu.disabled = !manualMarkers.length;
      get("delete-manual").disabled = !marker;
      if (marker) get("manual-color").value = marker.color;
      get("manual-categories").disabled = !marker;
      document
        .querySelectorAll('input[name="manual-category"]')
        .forEach((input) => {
          input.checked = Boolean(
            marker && marker.categories.includes(input.value),
          );
        });
      get("manual-count").textContent =
        `Repères personnels (${manualMarkers.length})`;
    }
    function refreshManualMarkers() {
      if (chart) {
        preparePointAnnotations();
        chart.data.datasets[2].data = manualMarkerData();
        chart.resize();
        chart.update("none");
      }
      updateManualControls();
    }
    function pinPoint(pointIndex) {
      if (!points[pointIndex]) return;
      if (!manualMarkers.some((marker) => marker.pointIndex === pointIndex)) {
        manualMarkers.push({
          pointIndex,
          color: get("manual-color").value,
          categories: [],
        });
        manualMarkers.sort(
          (first, second) => first.pointIndex - second.pointIndex,
        );
        saveManualMarkers();
      }
      selectedManual = pointIndex;
      selectPoint(pointIndex);
      refreshManualMarkers();
    }
    function calculateInflections() {
      const threshold = Number(get("slope-threshold").value);
      const windowMeters = Number(get("slope-window").value);
      const extremaOnly = get("extrema-only").checked;
      const minimumRelief = (threshold * windowMeters) / 200;
      const reliefText = `${number(minimumRelief, minimumRelief % 1 ? 1 : 0)} m`;
      get("slope-threshold-label").textContent = extremaOnly
        ? "Relief minimal"
        : "Variation / relief min.";
      get("slope-threshold-value").textContent = extremaOnly
        ? reliefText
        : `${number(threshold)} points / ${reliefText}`;
      get("slope-window-value").textContent = `${number(windowMeters)} m`;
      get("slope-threshold").setAttribute(
        "aria-valuetext",
        extremaOnly
          ? `${reliefText} de relief`
          : `${number(threshold)} points de pourcentage, ${reliefText} de relief`,
      );
      get("slope-window").setAttribute(
        "aria-valuetext",
        `${number(windowMeters)} mètres de chaque côté`,
      );
      inflections = get("show-inflections").checked
        ? detectSlopeChanges(points, threshold, windowMeters)
        : [];
      if (extremaOnly)
        inflections = inflections.filter((item) => item.kind !== "change");
      get("inflection-count").textContent = get("show-inflections").checked
        ? `${inflections.length} repère${inflections.length > 1 ? "s" : ""}`
        : "Masqués";
    }
    function selectChartPoint(event, instance) {
      if (
        event.x < instance.chartArea.left ||
        event.x > instance.chartArea.right
      )
        return;
      const hits = instance.getElementsAtEventForMode(
        event,
        "nearest",
        { intersect: true },
        false,
      );
      const marker =
        hits.find((element) => element.datasetIndex === 2) ||
        hits.find((element) => element.datasetIndex === 1);
      selectPoint(
        marker
          ? instance.data.datasets[marker.datasetIndex].data[marker.index]
              .pointIndex
          : nearestIndex(
              points,
              instance.scales.x.getValueForPixel(event.x) * 1000,
            ),
      );
    }
    function render() {
      const smoothing = Number(
        document.querySelector('input[name="smoothing"]:checked').value,
      );
      const nextPoints = buildProfile(segments, smoothing, (first, second) =>
        parser.calcDistanceBetween(first, second),
      );
      const oldDistance = points[selected]?.distance || 0;
      points = nextPoints;
      timeline = buildTimeline(points);
      calculateInflections();
      preparePointAnnotations();
      selected = nearestIndex(points, oldDistance);
      const last = points[points.length - 1];
      let minimum = Infinity;
      let maximum = -Infinity;
      const data = [];
      for (const point of points) {
        minimum = Math.min(minimum, point.altitude);
        maximum = Math.max(maximum, point.altitude);
        if (point.breakBefore && data.length)
          data.push({ x: point.distance / 1000, y: null });
        data.push({ x: point.distance / 1000, y: point.altitude });
      }
      altitudeAxis = altitudeGraduations(minimum, maximum);
      get("total-distance").textContent = kilometers(last.distance);
      get("total-up").textContent = meters(last.ascent);
      get("total-down").textContent = meters(last.descent);
      get("altitude-range").textContent =
        `${number(minimum)} / ${meters(maximum)}`;
      get("distance-end").textContent = kilometers(last.distance);
      get("position").max = points.length - 1;
      get("route-meta").textContent =
        `${number(points.length)} points GPS · ${segments.length} segment${segments.length > 1 ? "s" : ""} · ${smoothing ? `Lissage ${smoothing} m` : "Altitudes brutes"}`;
      if (chart) {
        chart.data.datasets[0].data = data;
        chart.data.datasets[1].data = inflectionData();
        chart.data.datasets[2].data = manualMarkerData();
        chart.options.scales.x.max = last.distance / 1000;
        chart.resize();
        chart.update("none");
      } else {
        chart = new window.Chart(get("profile-chart"), {
          type: "line",
          data: {
            datasets: [
              {
                data,
                borderColor: "#23734d",
                borderWidth: 2,
                backgroundColor: "#23734d16",
                fill: true,
                pointRadius: 0,
                tension: 0,
                spanGaps: false,
                order: 2,
              },
              {
                type: "scatter",
                label: "Ruptures de pente",
                data: inflectionData(),
                backgroundColor: "#f4cb35",
                borderColor: "#735600",
                borderWidth: 1.5,
                pointRadius: 5,
                pointHoverRadius: 8,
                pointHitRadius: 10,
                order: 1,
              },
              {
                type: "scatter",
                label: "Repères personnels",
                data: manualMarkerData(),
                backgroundColor: (context) => context.raw?.color || "#cf4273",
                borderColor: "#ffffff",
                borderWidth: 2,
                pointRadius: 7,
                pointHoverRadius: 9,
                pointHitRadius: 10,
                order: 0,
              },
            ],
          },
          plugins: [cursorPlugin],
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            parsing: false,
            events: ["mousemove", "click", "touchstart", "touchmove"],
            onHover(event, elements, instance) {
              selectChartPoint(event, instance);
            },
            onClick(event, elements, instance) {
              if (
                event.x < instance.chartArea.left ||
                event.x > instance.chartArea.right ||
                event.y < instance.chartArea.top ||
                event.y > instance.chartArea.bottom
              )
                return;
              selectChartPoint(event, instance);
              const marker = instance
                .getElementsAtEventForMode(
                  event,
                  "nearest",
                  { intersect: true },
                  false,
                )
                .find((element) => element.datasetIndex === 2);
              if (marker) {
                selectedManual = manualMarkers[marker.index].pointIndex;
                updateManualControls();
              } else if (get("place-manual").checked) pinPoint(selected);
            },
            plugins: {
              legend: { display: false },
              tooltip: {
                enabled: true,
                filter: (item) =>
                  item.datasetIndex === 2 ||
                  (item.datasetIndex === 1 &&
                    !manualMarkers.some(
                      (marker) => marker.pointIndex === item.raw.pointIndex,
                    )),
                displayColors: false,
                callbacks: {
                  title: () => "",
                  label: (item) => {
                    const point = points[item.raw.pointIndex];
                    const legs = markerLegs(
                      points,
                      [...inflections, ...manualMarkers].map(
                        (marker) => marker.pointIndex,
                      ),
                      item.raw.pointIndex,
                    );
                    const slope = (value) =>
                      Number.isFinite(value)
                        ? `${value >= 0 ? "+" : ""}${number(value, 1)}%`
                        : "n.d.";
                    return [
                      `Altitude : ${meters(point.altitude)}`,
                      `Kilométrage : ${kilometers(point.distance)}`,
                      `Distance : ${kilometers(legs.beforeDistance)}->${kilometers(legs.afterDistance)}`,
                      ...(timeline
                        ? [
                            `Temps écoulé : ${formatElapsed(point.timestamp - points[0].timestamp)}`,
                          ]
                        : []),
                      `D : +${Math.round(point.ascent)}m/-${Math.round(point.descent)}m`,
                      `Pente : ${slope(legs.beforeSlope)}->${slope(legs.afterSlope)}`,
                    ];
                  },
                },
              },
            },
            layout: {
              padding: {
                top: annotationPadding,
                right: 8,
                bottom: categoryIconRoom(),
              },
            },
            scales: {
              x: {
                type: "linear",
                bounds: "data",
                min: 0,
                max: last.distance / 1000,
                afterBuildTicks: (scale) => {
                  scale.ticks = distanceGraduations(scale.max).map((value) => ({
                    value,
                  }));
                },
                grid: {
                  display: true,
                  drawOnChartArea: false,
                  drawTicks: true,
                  tickLength: 5,
                  tickColor: "#88968d",
                },
                border: { color: "#dbe1dc" },
                ticks: {
                  color: "#6b756e",
                  autoSkip: false,
                  maxRotation: 0,
                  padding: 4,
                  font: { size: 11 },
                  callback: (value, index, ticks) => {
                    const step =
                      ticks.length > 1
                        ? Math.abs(ticks[1].value - ticks[0].value)
                        : 1;
                    return number(
                      value,
                      points[points.length - 1].distance >= 10000
                        ? 0
                        : Math.min(
                            8,
                            Math.max(0, -Math.floor(Math.log10(step || 1))),
                          ),
                    );
                  },
                },
              },
              y: {
                bounds: "data",
                afterFit: (scale) => {
                  scale.width = 64;
                },
                afterDataLimits: (scale) => {
                  scale.min = altitudeAxis.min;
                  scale.max = altitudeAxis.max;
                  if (!pointAnnotations.length) return;
                  const available =
                    scale.chart.height -
                    annotationPadding -
                    categoryIconRoom() -
                    40;
                  const range = Math.max(scale.max - scale.min, 10);
                  const remaining = Math.max(60, available - 122);
                  scale.max += (range * 122) / remaining;
                },
                afterBuildTicks: (scale) => {
                  scale.ticks = altitudeAxis.values.map((value) => ({ value }));
                },
                grid: { color: "#edf0ed" },
                border: { display: false },
                ticks: {
                  color: "#6b756e",
                  autoSkip: false,
                  padding: 10,
                  font: { size: 11 },
                  callback: (value) => number(value),
                },
              },
            },
          },
        });
      }
      updateManualControls();
      selectPoint(selected);
    }
    function loadText(text, fallbackName, demo = false) {
      const parsed = parseGPX(text);
      buildProfile(parsed.segments, 0, (first, second) =>
        parser.calcDistanceBetween(first, second),
      );
      segments = parsed.segments;
      points = [];
      selected = 0;
      routeName = parsed.name || fallbackName;
      const restored = restoreManualMarkers();
      render();
      get("route-name").textContent = routeName;
      get("source-badge").textContent = demo
        ? "Démonstration"
        : "Fichier local";
      status(
        restored
          ? ""
          : "Sauvegarde locale indisponible ou illisible : les repères restent disponibles pour cette session.",
      );
    }
    async function importFile(file) {
      if (!file || loading) return;
      if (file.size > 25 * 1024 * 1024) {
        status("Le fichier dépasse la limite de 25 Mo.");
        return;
      }
      loading = true;
      get("open-file").disabled = true;
      get("browse-file").disabled = true;
      status("Lecture du fichier GPX…");
      try {
        loadText(await file.text(), file.name.replace(/\.gpx$/i, ""));
      } catch (error) {
        status(error.message || "Impossible de lire ce fichier GPX.");
      } finally {
        loading = false;
        get("open-file").disabled = false;
        get("browse-file").disabled = false;
        get("file-input").value = "";
      }
    }
    function loadDemo() {
      if (loading) return;
      const anchors = [
        820, 860, 850, 1020, 1160, 1080, 1230, 1450, 1580, 1490, 1540, 1320,
        1210, 1260, 1040, 940, 980, 840,
      ];
      const samples = [];
      for (let index = 0; index <= 510; index++) {
        const position = index / 30;
        const lower = Math.min(Math.floor(position), anchors.length - 2);
        const fraction = position - lower;
        const altitude =
          anchors[lower] +
          (anchors[lower + 1] - anchors[lower]) * fraction +
          6 * Math.sin(index * 0.37) * Math.sin(Math.PI * fraction);
        const elapsed = Math.round(
          index * 28000 +
            320000 * (1 - Math.cos(index / 95)) +
            (index >= 270 ? 600000 : 0),
        );
        const time = new Date(
          Date.UTC(2026, 5, 14, 6, 0, 0) + elapsed,
        ).toISOString();
        samples.push(
          `<trkpt lat="${45.88 + index * 0.00019}" lon="${6.86 + index * 0.00019}"><ele>${altitude.toFixed(2)}</ele><time>${time}</time></trkpt>`,
        );
      }
      loadText(
        `<gpx version="1.1"><trk><name>La crête des Aiguilles</name><trkseg>${samples.join("")}</trkseg></trk></gpx>`,
        "Démonstration",
        true,
      );
    }
    get("open-file").addEventListener("click", () => get("file-input").click());
    get("browse-file").addEventListener("click", () =>
      get("file-input").click(),
    );
    get("file-input").addEventListener("change", (event) =>
      importFile(event.target.files[0]),
    );
    get("demo").addEventListener("click", loadDemo);
    get("pin-current").addEventListener("click", () => pinPoint(selected));
    get("place-manual").addEventListener("change", (event) => {
      get("profile-chart").style.cursor = event.target.checked
        ? "crosshair"
        : "default";
    });
    get("manual-selection").addEventListener("change", (event) => {
      selectedManual =
        event.target.value === "" ? null : Number(event.target.value);
      if (selectedManual !== null) selectPoint(selectedManual);
      updateManualControls();
    });
    get("manual-color").addEventListener("input", (event) => {
      const marker = manualMarkers.find(
        (item) => item.pointIndex === selectedManual,
      );
      if (!marker) return;
      marker.color = event.target.value;
      saveManualMarkers();
      refreshManualMarkers();
    });
    document
      .querySelectorAll('input[name="manual-category"]')
      .forEach((input) => {
        input.addEventListener("change", () => {
          const marker = manualMarkers.find(
            (item) => item.pointIndex === selectedManual,
          );
          if (!marker) return;
          marker.categories = [
            ...document.querySelectorAll(
              'input[name="manual-category"]:checked',
            ),
          ].map((checkbox) => checkbox.value);
          saveManualMarkers();
          refreshManualMarkers();
        });
      });
    get("delete-manual").addEventListener("click", () => {
      manualMarkers = manualMarkers.filter(
        (marker) => marker.pointIndex !== selectedManual,
      );
      selectedManual = null;
      saveManualMarkers();
      refreshManualMarkers();
    });
    for (const id of [
      "show-inflections",
      "extrema-only",
      "slope-threshold",
      "slope-window",
    ]) {
      get(id).addEventListener("input", () => {
        calculateInflections();
        if (chart) {
          preparePointAnnotations();
          chart.data.datasets[1].data = inflectionData();
          chart.data.datasets[2].data = manualMarkerData();
          chart.resize();
          chart.update("none");
          selectPoint(selected);
        }
      });
    }
    get("position").addEventListener("input", (event) =>
      selectPoint(Number(event.target.value)),
    );
    get("profile-chart").addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      selectPoint(
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? points.length - 1
            : selected + (event.key === "ArrowLeft" ? -step : step),
      );
    });
    document.querySelectorAll('input[name="smoothing"]').forEach((input) =>
      input.addEventListener("change", () => {
        try {
          render();
        } catch (error) {
          status(error.message);
        }
      }),
    );
    const dropZone = get("drop-zone");
    for (const eventName of ["dragenter", "dragover"]) {
      dropZone.addEventListener(eventName, (event) => {
        event.preventDefault();
        dropZone.classList.add("dragging");
      });
    }
    dropZone.addEventListener("dragleave", (event) => {
      if (!dropZone.contains(event.relatedTarget))
        dropZone.classList.remove("dragging");
    });
    dropZone.addEventListener("drop", (event) => {
      event.preventDefault();
      dropZone.classList.remove("dragging");
      importFile(event.dataTransfer.files[0]);
    });
    window.addEventListener("dragover", (event) => event.preventDefault());
    window.addEventListener("drop", (event) => event.preventDefault());
    get("export-csv").addEventListener("click", () => {
      if (!points.length) return;
      const rows = [
        "distance_m;altitude_m;altitudebrute__m;d_pluscumule__m;dmoinscumule___m;debut_segment",
      ];
      for (const point of points)
        rows.push(
          [
            point.distance,
            point.altitude,
            point.rawAltitude,
            point.ascent,
            point.descent,
          ]
            .map((value) => value.toFixed(2).replace(".", ","))
            .join(";") + `;${point.breakBefore ? 1 : 0}`,
        );
      const url = URL.createObjectURL(
        new Blob(["﻿", rows.join("\r\n")], { type: "text/csv;charset=utf-8" }),
      );
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${routeName.replace(/[^a-zA-Z0-9_-]+/g, "_") || "parcours"}-profil.csv`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    let annotationWidth = -1;
    const annotationObserver = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      if (width === annotationWidth) return;
      annotationWidth = width;
      if (chart && preparePointAnnotations()) {
        chart.resize();
        chart.update("none");
      }
    });
    annotationObserver.observe(get("chart-scroll"));
    try {
      loadDemo();
    } catch (error) {
      status(error.message);
    }
  });
}
