<?php
/**
 * Plugin Name: MCP WordPress Companion
 * Description: REST endpoints for scoped cache purges, native revision restore, Blocksy page layout, and Elementor document access. Drop in wp-content/mu-plugins/.
 * Version: 1.2.0
 * License: MIT
 */

if (!defined('ABSPATH')) {
    exit;
}

add_action('rest_api_init', function () {
    register_rest_route('wp-mcp/v1', '/flush-cache', array(
        'methods' => 'POST',
        'callback' => 'mcp_wp_flush_cache_handler',
        'args' => array(
            'page_id' => array(
                'type' => 'integer',
                'required' => false,
                'sanitize_callback' => 'absint',
                'validate_callback' => function ($value) {
                    return absint($value) > 0;
                },
            ),
        ),
        'permission_callback' => function ($request) {
            $page_id = absint($request->get_param('page_id'));
            return $page_id
                ? current_user_can('edit_post', $page_id)
                : current_user_can('edit_pages');
        },
    ));

    register_rest_route('wp-mcp/v1', '/revisions/restore', array(
        'methods' => 'POST',
        'callback' => 'mcp_wp_restore_revision_handler',
        'args' => array(
            'post_id' => array(
                'type' => 'integer',
                'required' => true,
                'sanitize_callback' => 'absint',
                'validate_callback' => function ($value) {
                    return absint($value) > 0;
                },
            ),
            'revision_id' => array(
                'type' => 'integer',
                'required' => true,
                'sanitize_callback' => 'absint',
                'validate_callback' => function ($value) {
                    return absint($value) > 0;
                },
            ),
        ),
        'permission_callback' => function ($request) {
            return current_user_can('edit_post', absint($request->get_param('post_id')));
        },
    ));

    register_rest_route('wp-mcp/v1', '/blocksy/page-layout', array(
        'methods' => array('GET', 'POST'),
        'callback' => 'mcp_wp_blocksy_page_layout_handler',
        'args' => array(
            'page_id' => array(
                'type' => 'integer',
                'required' => true,
                'sanitize_callback' => 'absint',
                'validate_callback' => function ($value) {
                    return absint($value) > 0;
                },
            ),
            'sidebar' => array(
                'type' => 'string',
                'required' => false,
                'enum' => array('right', 'left', 'none'),
            ),
        ),
        'permission_callback' => function ($request) {
            return current_user_can('edit_post', absint($request->get_param('page_id')));
        },
    ));

    register_rest_route('wp-mcp/v1', '/elementor/document', array(
        'methods' => array('GET', 'POST'),
        'callback' => 'mcp_wp_elementor_document_handler',
        'args' => array(
            'page_id' => array(
                'type' => 'integer',
                'required' => true,
                'sanitize_callback' => 'absint',
                'validate_callback' => function ($value) {
                    return absint($value) > 0;
                },
            ),
            'widget_id' => array(
                'type' => 'string',
                'required' => false,
                'sanitize_callback' => 'sanitize_text_field',
            ),
            'shortcode' => array(
                'type' => 'string',
                'required' => false,
            ),
        ),
        'permission_callback' => function ($request) {
            return current_user_can('edit_post', absint($request->get_param('page_id')));
        },
    ));
});

function mcp_wp_blocksy_page_layout_handler($request)
{
    $page_id = absint($request->get_param('page_id'));
    $page = get_post($page_id);
    if (!$page || $page->post_type !== 'page') {
        return new WP_Error('wp_mcp_page_not_found', 'The requested page does not exist.', array('status' => 404));
    }
    if (!function_exists('blocksy_get_post_options')) {
        return new WP_Error('wp_mcp_blocksy_unavailable', 'The active theme does not expose Blocksy page options.', array('status' => 501));
    }

    $options = get_post_meta($page_id, 'blocksy_post_meta_options', true);
    if (!is_array($options)) {
        $options = array();
    }
    $structures = array('right' => 'type-1', 'left' => 'type-2', 'none' => 'type-4');
    $current_structure = isset($options['page_structure_type']) ? $options['page_structure_type'] : 'default';
    $current_sidebar = array_search($current_structure, $structures, true);
    if ($current_sidebar === false) {
        $current_sidebar = 'inherit';
    }

    if ($request->get_method() === 'GET') {
        return new WP_REST_Response(array(
            'page_id' => $page_id,
            'sidebar' => $current_sidebar,
            'page_structure_type' => $current_structure,
        ), 200);
    }

    $sidebar = $request->get_param('sidebar');
    if (!isset($structures[$sidebar])) {
        return new WP_Error('wp_mcp_invalid_sidebar', 'POST requires sidebar: right, left, or none.', array('status' => 400));
    }
    $options['page_structure_type'] = $structures[$sidebar];
    update_post_meta($page_id, 'blocksy_post_meta_options', $options);
    clean_post_cache($page_id);
    do_action('litespeed_purge_post', $page_id);

    return new WP_REST_Response(array(
        'success' => true,
        'page_id' => $page_id,
        'sidebar' => $sidebar,
        'page_structure_type' => $structures[$sidebar],
    ), 200);
}

function mcp_wp_restore_revision_handler($request)
{
    $post_id = absint($request->get_param('post_id'));
    $revision_id = absint($request->get_param('revision_id'));
    $revision_parent = wp_is_post_revision($revision_id);

    if (!$revision_parent || absint($revision_parent) !== $post_id) {
        return new WP_Error(
            'wp_mcp_invalid_revision',
            'The revision does not belong to the requested post.',
            array('status' => 400)
        );
    }

    $restored_id = wp_restore_post_revision($revision_id);
    if (!$restored_id) {
        return new WP_Error(
            'wp_mcp_revision_restore_failed',
            'WordPress could not restore the requested revision.',
            array('status' => 500)
        );
    }

    return new WP_REST_Response(array(
        'success' => true,
        'post_id' => absint($restored_id),
        'revision_id' => $revision_id,
    ), 200);
}

function mcp_wp_flush_cache_handler($request)
{
    $results = array();

    $page_id = absint($request->get_param('page_id'));

    // A page-scoped request avoids clearing caches belonging to unrelated posts.
    if ($page_id) {
        clean_post_cache($page_id);
        delete_post_meta($page_id, '_elementor_css');
        $results[] = "WordPress and Elementor metadata cleared for page #$page_id";

        do_action('litespeed_purge_post', $page_id);
        $results[] = "LiteSpeed page purge requested for #$page_id";

        if (function_exists('wp_cache_post_change')) {
            wp_cache_post_change($page_id);
            $results[] = "WP Super Cache page purge requested for #$page_id";
        }
        if (function_exists('w3tc_flush_post')) {
            w3tc_flush_post($page_id);
            $results[] = "W3 Total Cache page purge requested for #$page_id";
        }

        return new WP_REST_Response(array(
            'success' => true,
            'scope' => 'post',
            'page_id' => $page_id,
            'actions' => $results,
        ), 200);
    }

    // A site-wide request is explicit and only invokes page-cache integrations.
    if (class_exists('Elementor\Plugin')) {
        Elementor\Plugin::$instance->files_manager->clear_cache();
        $results[] = 'Elementor CSS cache cleared';
    }

    if (class_exists('LiteSpeed\Purge')) {
        do_action('litespeed_purge_all');
        $results[] = 'LiteSpeed cache purged';
    }
    if (function_exists('wp_cache_clear_cache')) {
        wp_cache_clear_cache();
        $results[] = 'WP Super Cache cleared';
    }
    if (function_exists('w3tc_flush_all')) {
        w3tc_flush_all();
        $results[] = 'W3 Total Cache flushed';
    }
    if (function_exists('wpfc_clear_all_cache')) {
        wpfc_clear_all_cache();
        $results[] = 'WP Fastest Cache cleared';
    }

    return new WP_REST_Response(array(
        'success' => true,
        'scope' => 'site',
        'actions' => $results,
    ), 200);
}

/**
 * Read or mutate the Elementor document of a post.
 *
 * Elementor keeps its document in the protected `_elementor_data` post meta,
 * so core REST cannot read or write it: writes through /wp/v2/pages are
 * silently discarded. This endpoint goes through Elementor's own document API
 * when the plugin is active, and falls back to a direct meta write otherwise.
 */
function mcp_wp_elementor_document_handler($request)
{
    $page_id = absint($request->get_param('page_id'));
    $post = get_post($page_id);
    if (!$post) {
        return new WP_Error('wp_mcp_page_not_found', 'The requested page does not exist.', array('status' => 404));
    }

    $elements = mcp_wp_elementor_elements($page_id);
    if (null === $elements) {
        return new WP_Error(
            'wp_mcp_elementor_no_document',
            'This post has no Elementor document. Build the page with Elementor first, or use the regular content tools.',
            array('status' => 409)
        );
    }

    if ('GET' === $request->get_method()) {
        $shortcode_widgets = mcp_wp_elementor_shortcode_widgets($elements);
        return new WP_REST_Response(array(
            'page_id' => $page_id,
            'post_type' => $post->post_type,
            'built_with_elementor' => 'builder' === get_post_meta($page_id, '_elementor_edit_mode', true),
            'elementor_version' => (string) get_post_meta($page_id, '_elementor_version', true),
            'element_count' => mcp_wp_elementor_count($elements),
            'shortcode_widgets' => $shortcode_widgets,
        ), 200);
    }

    $shortcode = $request->get_param('shortcode');
    if (null === $shortcode || '' === trim((string) $shortcode)) {
        return new WP_Error(
            'wp_mcp_elementor_shortcode_required',
            'POST requires a non-empty shortcode string.',
            array('status' => 400)
        );
    }

    $matches = mcp_wp_elementor_shortcode_widgets($elements);
    $widget_id = $request->get_param('widget_id');
    if ($widget_id) {
        $matches = array_values(array_filter($matches, function ($item) use ($widget_id) {
            return $item['widget_id'] === $widget_id;
        }));
        if (!$matches) {
            return new WP_Error(
                'wp_mcp_elementor_widget_not_found',
                sprintf('No shortcode widget with id %s exists in this document.', $widget_id),
                array('status' => 404)
            );
        }
    }

    if (count($matches) !== 1) {
        return new WP_Error(
            'wp_mcp_elementor_ambiguous_widget',
            count($matches)
                ? 'This document has multiple shortcode widgets; pass widget_id to select one.'
                : 'This document has no shortcode widget to update.',
            array(
                'status' => 409,
                'widget_ids' => wp_list_pluck($matches, 'widget_id'),
            )
        );
    }

    $target = $matches[0];
    $updated_elements = mcp_wp_elementor_replace_shortcode($elements, $target['widget_id'], (string) $shortcode);
    if (null === $updated_elements) {
        return new WP_Error(
            'wp_mcp_elementor_widget_not_found',
            'The shortcode widget disappeared while the document was being updated.',
            array('status' => 409)
        );
    }

    $strategy = mcp_wp_elementor_save($page_id, $updated_elements);

    return new WP_REST_Response(array(
        'success' => true,
        'page_id' => $page_id,
        'widget_id' => $target['widget_id'],
        'previous_shortcode' => $target['shortcode'],
        'shortcode' => (string) $shortcode,
        'save_strategy' => $strategy,
    ), 200);
}

/**
 * @param int $page_id
 * @return array<int, array<string, mixed>>|null Null when the post has no document.
 */
function mcp_wp_elementor_elements($page_id)
{
    if (class_exists('\Elementor\Plugin') && isset(\Elementor\Plugin::$instance->documents)) {
        $document = \Elementor\Plugin::$instance->documents->get($page_id);
        if ($document && $document->is_built_with_elementor()) {
            $data = $document->get_elements_data();
            if (is_array($data) && !empty($data)) {
                return $data;
            }
        }
    }

    $raw = get_post_meta($page_id, '_elementor_data', true);
    if (is_array($raw)) {
        return $raw ?: null;
    }
    if (!is_string($raw) || '' === trim($raw)) {
        return null;
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : null;
}

/** @param array<int, array<string, mixed>> $elements */
function mcp_wp_elementor_count($elements)
{
    $count = 0;
    foreach ($elements as $element) {
        $count++;
        if (!empty($element['elements']) && is_array($element['elements'])) {
            $count += mcp_wp_elementor_count($element['elements']);
        }
    }
    return $count;
}

/**
 * @param array<int, array<string, mixed>> $elements
 * @return array<int, array<string, mixed>>
 */
function mcp_wp_elementor_shortcode_widgets($elements)
{
    $found = array();
    foreach ($elements as $element) {
        $is_shortcode = isset($element['elType'], $element['widgetType'])
            && 'widget' === $element['elType']
            && 'shortcode' === $element['widgetType'];
        if ($is_shortcode) {
            $found[] = array(
                'widget_id' => isset($element['id']) ? (string) $element['id'] : '',
                'shortcode' => isset($element['settings']['shortcode']) ? (string) $element['settings']['shortcode'] : '',
            );
        }
        if (!empty($element['elements']) && is_array($element['elements'])) {
            $found = array_merge($found, mcp_wp_elementor_shortcode_widgets($element['elements']));
        }
    }
    return $found;
}

/**
 * @param array<int, array<string, mixed>> $elements
 * @return array<int, array<string, mixed>>|null
 */
function mcp_wp_elementor_replace_shortcode($elements, $widget_id, $shortcode)
{
    $replaced = false;
    foreach ($elements as $index => $element) {
        $is_target = isset($element['id'], $element['widgetType'])
            && $element['id'] === $widget_id
            && 'shortcode' === $element['widgetType'];
        if ($is_target) {
            if (!isset($element['settings']) || !is_array($element['settings'])) {
                $element['settings'] = array();
            }
            $element['settings']['shortcode'] = $shortcode;
            $replaced = true;
        }
        if (!empty($element['elements']) && is_array($element['elements'])) {
            $children = mcp_wp_elementor_replace_shortcode($element['elements'], $widget_id, $shortcode);
            if (null !== $children) {
                $element['elements'] = $children;
                $replaced = true;
            }
        }
        $elements[$index] = $element;
    }
    return $replaced ? $elements : null;
}

/**
 * @param int $page_id
 * @param array<int, array<string, mixed>> $elements
 * @return string Which strategy persisted the document.
 */
function mcp_wp_elementor_save($page_id, $elements)
{
    if (class_exists('\Elementor\Plugin') && isset(\Elementor\Plugin::$instance->documents)) {
        $document = \Elementor\Plugin::$instance->documents->get($page_id);
        if ($document) {
            $result = $document->save(array('elements' => $elements));
            if (false !== $result) {
                return 'elementor_document_api';
            }
        }
    }

    update_post_meta($page_id, '_elementor_data', wp_slash(wp_json_encode($elements)));
    delete_post_meta($page_id, '_elementor_css');
    if (class_exists('\Elementor\Plugin') && isset(\Elementor\Plugin::$instance->files_manager)) {
        \Elementor\Plugin::$instance->files_manager->clear_cache();
    }
    clean_post_cache($page_id);
    do_action('litespeed_purge_post', $page_id);
    return 'direct_meta_write';
}
