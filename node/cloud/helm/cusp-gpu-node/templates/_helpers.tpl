{{- define "cusp.fullname" -}}
{{- if contains .Chart.Name .Release.Name }}{{ .Release.Name | trunc 50 | trimSuffix "-" }}{{ else }}{{ printf "%s-%s" .Release.Name .Chart.Name | trunc 50 | trimSuffix "-" }}{{ end }}
{{- end }}

{{- define "cusp.selector" -}}
app.kubernetes.io/name: {{ .Chart.Name }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "cusp.labels" -}}
{{ include "cusp.selector" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end }}

{{- define "cusp.image" -}}
{{- if not .Values.image.repository }}{{ fail "set image.repository to your build of node/cloud/docker" }}{{ end }}
{{- if .Values.image.digest }}{{ .Values.image.repository }}@{{ .Values.image.digest }}{{ else if .Values.image.tag }}{{ .Values.image.repository }}:{{ .Values.image.tag }}{{ else }}{{ fail "set image.digest or image.tag" }}{{ end }}
{{- end }}
