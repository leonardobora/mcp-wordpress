<?php
/**
 * Plugin Name: MCP WordPress Companion
 * Description: REST endpoints for scoped cache purges and native revision restore. Drop in wp-content/mu-plugins/.
 * Version: 1.1.0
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
